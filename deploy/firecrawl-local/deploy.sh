#!/usr/bin/env bash
# The server side of the Firecrawl Local deploy. The workflows put this folder in
# $DEPLOY_PATH/firecrawl-local, inside the gateway's folder, and run:
#
#   start           install uploaded *.new files, bring Local up and require a real render
#   gateway-env     print the lines that point the gateway's .env at Local
#   retire-old      take the old stack (../firecrawl) down, once the gateway reaches Local
#   refresh IMAGE   swap in a rebuild of the same version (TAG-next) with changed packages
#
# `verified` holds the ID of the last container that rendered a page. Job logs of a public
# repository are public, so nothing here prints the token or the logs of Local.
set -euo pipefail
cd "$(dirname "$0")"

command=${1:?usage: deploy.sh start|gateway-env|retire-old|refresh IMAGE}
url=http://firecrawl-local:3002
marker=verified
# Hex, as `openssl rand -hex 32` prints it, and the other characters no .env reader changes.
safe_token='[A-Za-z0-9._~+/=-]{16,}'

# One deploy at a time, under the same lock as the gateway's deploy.sh.
exec 9<..
if ! flock -n 9; then
  echo "deploy: waiting for another deploy to finish" >&2
  flock -w 600 9 || {
    echo "deploy: another deploy is still running" >&2
    exit 1
  }
fi
# As in the gateway's deploy.sh, `tee -p` lets the script finish after a lost SSH connection.
# `gateway-env` is left alone: its output is data.
if [[ $command != gateway-env ]]; then
  exec > >(
    umask 077
    exec tee -p last-deploy.log 9<&-
  ) 2>&1
fi

# Set to `-p NAME` for the trial.
project=()
compose() { docker compose "${project[@]}" "$@" </dev/null; }
container() { compose ps -a -q firecrawl-local; }
configured_image() { compose config --images; }

up() {
  compose up -d --no-build --wait --wait-timeout 180 "$@" && return
  compose ps -a
  return 1
}

# The container's own health check also passes when the probe page cannot be reached, so this
# forces a render and accepts nothing but a passing one.
rendered() {
  local attempt output processes
  for attempt in 1 2 3; do
    # stderr is dropped: curl names the probe page there.
    output=$(compose exec -T -e HEALTH_PROBE_INTERVAL_SECONDS=0 -e HEALTH_RESTART_AFTER_FAILURES=0 \
      firecrawl-local healthcheck 2>/dev/null) && [[ $output == ok ]] && break
    echo "deploy: no render yet: $output"
    ((attempt < 3)) || return 1
    sleep "${RENDER_RETRY_SECONDS:-10}"
  done
  processes=$(docker top "$(container)") || return 1
  if grep -q -- --no-sandbox <<<"$processes"; then
    echo "deploy: Chrome runs without its sandbox"
    return 1
  fi
}

prove() {
  rendered || return 1
  container >"$marker"
}

# Judges the file before Compose reads it: Compose would expand or cut a `$`, print what follows
# it, and let a later line win. So every line naming the token must be the plain form.
token_is_safe() {
  local line found=0 plain="^FIRECRAWL_LOCAL_TOKEN=$safe_token\$"
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*# || $line != *FIRECRAWL_LOCAL_TOKEN* ]] && continue
    [[ $line =~ $plain ]] || return 1
    found=1
  done <"$1"
  ((found))
}

refuse_token() {
  echo "deploy: the token is shorter than 16 characters or unsafe in .env; use openssl rand -hex 32" >&2
  exit 1
}

start() {
  local file image id env=.env
  [[ ! -f .env.new ]] || env=.env.new
  token_is_safe "$env" || refuse_token
  for file in docker-compose.yml seccomp_profile.json .env; do
    [[ ! -f $file.new ]] || mv -f "$file.new" "$file"
  done
  image=$(configured_image)
  # Pulled only when missing: a refresh moves the local tag ahead of the registry.
  docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image"
  up
  id=$(container)
  if [[ -f $marker && $(<"$marker") == "$id" &&
    $(docker inspect -f '{{.State.Health.Status}}' "$id") == healthy ]]; then
    echo "deploy: Firecrawl Local is unchanged"
    return
  fi
  prove || {
    echo "deploy: Firecrawl Local did not render a page"
    exit 1
  }
  echo "deploy: Firecrawl Local rendered a page"
}

gateway_env() {
  local id token network
  if [[ ! -f $marker ]]; then
    echo "deploy: Firecrawl Local has not rendered a page yet" >&2
    exit 1
  fi
  id=$(container)
  token=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" |
    sed -n 's/^FIRECRAWL_LOCAL_TOKEN=//p')
  [[ $token =~ ^$safe_token$ ]] || refuse_token
  network=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$id")
  printf 'FIRECRAWL_SELF_HOSTED_URL=%s\nFIRECRAWL_SELF_HOSTED_TOKEN=%s\nFIRECRAWL_NETWORK=%s\n' \
    "$url" "$token" "${network%%$'\n'*}"
}

retire_old() {
  local old=../firecrawl check
  if [[ ! -f $old/docker-compose.yml ]]; then
    echo "deploy: there is no old stack to remove"
    return
  fi
  # /ready says nothing about the backend, so ask Local with the gateway's own URL and token.
  check="const {FIRECRAWL_SELF_HOSTED_URL: url, FIRECRAWL_SELF_HOSTED_TOKEN: token} = process.env;
if (url !== '$url') process.exit(1);
fetch(url + '/health', {headers: {authorization: 'Bearer ' + token}, redirect: 'error', signal: AbortSignal.timeout(5000)})
  .then((response) => process.exit(response.status === 200 ? 0 : 1))
  .catch(() => process.exit(1));"
  if ! (cd .. && compose exec -T gateway bun -e "$check"); then
    echo "deploy: the gateway does not reach Firecrawl Local; keeping the old stack"
    exit 1
  fi
  (cd "$old" && compose down --remove-orphans)
  # Without its Compose file, later deploys leave this folder alone.
  rm -f "$old/docker-compose.yml" "$old/.env"
  echo "deploy: removed the old stack"
}

packages() {
  docker run --rm --network none --entrypoint dpkg-query "$1" -W -f '${Package} ${Version}\n'
}

trial_down() {
  compose down --remove-orphans --timeout 5
}

# Runs the rebuilt image beside the live one, under its own project, network and a random port.
trial() {
  local name
  name=$(compose config | sed -n 's/^name: //p')
  (
    project=(-p "$name-trial")
    export FIRECRAWL_LOCAL_IMAGE=$1 FIRECRAWL_LOCAL_PORT=0
    trial_down >/dev/null 2>&1 || true
    trap 'trial_down >/dev/null 2>&1' EXIT
    up && rendered
  )
}

refresh() {
  local new=${1:?usage: deploy.sh refresh IMAGE} current before after
  if [[ ! -f $marker ]]; then
    echo "deploy: Firecrawl Local has not rendered a page yet; nothing to refresh"
    return
  fi
  current=$(configured_image)
  if [[ $new != "$current-next" ]]; then
    echo "deploy: $new is not a rebuild of $current; a push is pending"
    return
  fi
  before=$(packages "$current")
  after=$(packages "$new")
  if [[ $before == "$after" ]]; then
    echo "deploy: no package changed"
    return
  fi
  if ! trial "$new"; then
    echo "deploy: the rebuilt image failed its trial; Firecrawl Local was not touched"
    exit 1
  fi
  docker tag "$current" "$current-previous"
  docker tag "$new" "$current"
  if up --force-recreate && prove; then
    echo "deploy: refreshed"
    return
  fi
  echo "deploy: the rebuilt image failed once live; restoring the previous one"
  docker tag "$current-previous" "$current"
  up --force-recreate && prove || echo "deploy: the previous image did not recover"
  exit 1
}

case $command in
start) start ;;
gateway-env) gateway_env ;;
retire-old) retire_old ;;
refresh) refresh "${2:-}" ;;
*)
  echo "unknown command: $command" >&2
  exit 2
  ;;
esac
