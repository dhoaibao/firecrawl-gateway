#!/usr/bin/env bash
# Tests deploy.sh against a disposable copy of the server layout: a gateway folder, with
# firecrawl-local and the old firecrawl stack beside it. Stub images stand in for Firecrawl
# Local, so nothing is built from crates.io. Project names, networks and ports (13021-13024)
# are its own, and everything it started is removed. Needs Docker.
#
# Usage: test-deploy.sh start|env|retire|refresh
set -euo pipefail

scenario=${1:?usage: test-deploy.sh start|env|retire|refresh}
src=$(cd "$(dirname "$0")" && pwd)
case $scenario in
start) port=13021 ;;
env) port=13022 ;;
retire) port=13023 ;;
refresh) port=13024 ;;
*)
  echo "unknown scenario: $scenario" >&2
  exit 2
  ;;
esac
prefix=fc-local-test-$scenario
work=$(mktemp -d)
local_dir=$work/firecrawl-local
old_dir=$work/firecrawl
token=0123456789abcdef-local-test

unset COMPOSE_FILE COMPOSE_PROFILES COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES
unset FIRECRAWL_LOCAL_TOKEN FIRECRAWL_LOCAL_IMAGE FIRECRAWL_LOCAL_PORT FIRECRAWL_NETWORK
export RENDER_RETRY_SECONDS=0

containers_of() { # project
  docker ps -aq --filter "label=com.docker.compose.project=$1"
}

cleanup() {
  status=$?
  # What a scenario never created must not stop the rest of the cleanup.
  set +e
  local project
  for project in gateway old local local-trial; do
    containers_of "$prefix-$project" | xargs -r docker rm -f >/dev/null 2>&1
  done
  docker network ls -q --filter "name=$prefix" | xargs -r docker network rm >/dev/null 2>&1
  docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$prefix-" |
    xargs -r docker image rm >/dev/null 2>&1
  rm -r "$work"
  exit "$status"
}
trap cleanup EXIT

die() {
  echo "FAIL: $*" >&2
  [[ -f $work/deploy.log ]] && tail -30 "$work/deploy.log" >&2
  exit 1
}
pass() { echo "ok: $*"; }

# One stub base, and one small layer per variant.
build_images() {
  local context=$work/context
  mkdir -p "$context"
  cat >"$context/stub.js" <<'EOF'
const token = process.env.FIRECRAWL_LOCAL_TOKEN;
// Shows up in `docker top` the way an unsandboxed Chrome would.
if (process.env.STUB_MODE === "nosandbox")
  Bun.spawn(["sh", "-c", "sleep 1000; :", "chromium", "--no-sandbox"]);
Bun.serve({
  port: 3002,
  hostname: "0.0.0.0",
  fetch(request) {
    const ok =
      new URL(request.url).pathname === "/health" &&
      request.headers.get("authorization") === `Bearer ${token}`;
    return new Response(ok ? "ok" : "no", { status: ok ? 200 : 401 });
  },
});
EOF
  # Like the real health check, but only a forced render can fail.
  cat >"$context/healthcheck" <<'EOF'
#!/bin/sh
if [ "${HEALTH_PROBE_INTERVAL_SECONDS:-300}" = 0 ]; then
  [ -e /tmp/stub-broken ] && { echo "browser scrape of the probe page failed"; exit 1; }
  case $STUB_MODE in
  skip) echo "probe page unreachable, skipped"; exit 0 ;;
  fail) echo "browser scrape of the probe page failed"; exit 1 ;;
  # The trial is published on a random port (0), the live container on a fixed one.
  livefail) [ "$STUB_PORT" = 0 ] || { echo "browser scrape of the probe page failed"; exit 1; } ;;
  esac
fi
echo ok
EOF
  cat >"$context/dpkg-query" <<'EOF'
#!/bin/sh
echo "chromium $STUB_PKG"
EOF
  docker build -q -t "$prefix-stub:base" -f - "$context" >/dev/null <<'EOF'
FROM oven/bun:1.5.0-alpine
COPY stub.js /stub.js
COPY --chmod=0755 healthcheck dpkg-query /usr/local/bin/
ENTRYPOINT ["bun", "/stub.js"]
EOF
}
variant() { # tag mode package-version
  printf 'FROM %s-stub:base\nENV STUB_MODE=%s STUB_PKG=%s\nLABEL variant=%s\n' "$prefix" "$2" "$3" "$1" |
    docker build -q -t "$prefix-local:$1" -f - "$work/context" >/dev/null
}

# A new .env for Local, left for `start` to install, as the workflow uploads it.
set_image() { # image [token]
  cat >"$local_dir/.env.new" <<EOF
FIRECRAWL_LOCAL_TOKEN=${2:-$token}
FIRECRAWL_LOCAL_IMAGE=$1
FIRECRAWL_LOCAL_PORT=$port
HEALTH_INTERVAL=1s
EOF
}

setup() {
  mkdir -p "$local_dir" "$old_dir"
  # The real Compose file under a test project name; STUB_PORT tells a trial from the live one.
  # Compose expands the variable, not this script.
  # shellcheck disable=SC2016
  sed -e "s/^name: firecrawl-local\$/name: $prefix-local/" \
    -e 's/^\( *\)FIRECRAWL_CLOUD: "off"$/&\n\1STUB_PORT: ${FIRECRAWL_LOCAL_PORT:-3012}/' \
    "$src/docker-compose.yml" >"$local_dir/docker-compose.yml"
  grep -q "^name: $prefix-local\$" "$local_dir/docker-compose.yml" || die "the compose copy kept its name"
  cp "$src/seccomp_profile.json" "$local_dir/"
  cp "$src/deploy.sh" "$local_dir/" 2>/dev/null || true

  cat >"$work/docker-compose.yml" <<EOF
name: $prefix-gateway
services:
  gateway:
    image: $prefix-stub:base
    entrypoint: ["bun", "-e", "setInterval(()=>{},1000)"]
    init: true
    env_file: .env
    networks: [firecrawl]
networks:
  firecrawl:
    name: \${FIRECRAWL_NETWORK:?set FIRECRAWL_NETWORK}
    external: true
EOF
  cat >"$old_dir/docker-compose.yml" <<EOF
name: $prefix-old
services:
  api:
    image: $prefix-stub:base
    entrypoint: ["bun", "-e", "setInterval(()=>{},1000)"]
    init: true
    env_file: .env
EOF
  echo "OLD=1" >"$old_dir/.env"
  build_images
}

# Sets deploy_status; the output, with what the script's own `tee` still holds, is in deploy.log.
deploy() {
  set +e
  "$local_dir/deploy.sh" "$@" 2>&1 | cat >"$work/deploy.log"
  deploy_status=${PIPESTATUS[0]}
  set -e
}
deploy_ok() {
  deploy "$@"
  [[ $deploy_status == 0 ]] || die "deploy.sh $* exited $deploy_status"
}
deploy_fails() {
  deploy "$@"
  [[ $deploy_status != 0 ]] || die "deploy.sh $* succeeded"
}

local_container() { containers_of "$prefix-local"; }
running_image() { docker inspect -f '{{.Image}}' "$(local_container)"; }
image_id() { docker image inspect -f '{{.Id}}' "$1"; }
healthy() { [[ $(docker inspect -f '{{.State.Health.Status}}' "$(local_container)") == healthy ]]; }
marker() { cat "$local_dir/verified" 2>/dev/null; }
assert_proven() {
  [[ $(marker) == "$(docker inspect -f '{{.Id}}' "$(local_container)")" ]] ||
    die "the marker does not name the running container"
}

start_ok_local() {
  variant ok ok 1
  set_image "$prefix-local:ok"
  deploy_ok start
  assert_proven
}

# Writes the gateway .env as the workflow does: the old values, then what gateway-env prints.
gateway_env() {
  local lines
  lines=$("$local_dir/deploy.sh" gateway-env 2>"$work/deploy.log") || return 1
  cat >"$work/.env" <<EOF
FIRECRAWL_SELF_HOSTED_URL=http://api:3002
FIRECRAWL_SELF_HOSTED_TOKEN=old-token-0123456789
FIRECRAWL_NETWORK=firecrawl_backend
$lines
EOF
}

setup

case $scenario in
start)
  variant fail fail 1
  variant skip skip 1
  variant nosandbox nosandbox 1
  for bad in localhost:1/fc/local:missing "$prefix-local:fail" "$prefix-local:skip" "$prefix-local:nosandbox"; do
    set_image "$bad"
    deploy_fails start
    [[ -z $(marker) ]] || die "$bad left a verified marker"
    pass "start fails for $bad"
  done
  start_ok_local
  [[ ! -e $local_dir/.env.new ]] || die "the uploaded .env was not installed"
  pass "a real render writes the marker"
  before=$(local_container)
  docker exec "$before" touch /tmp/stub-broken
  deploy_ok start
  [[ $(local_container) == "$before" ]] || die "an unchanged start replaced the container"
  pass "an unchanged, verified container is kept without a new render"
  ;;
env)
  gateway_env && die "gateway-env answered before Local was proven"
  start_ok_local
  gateway_env || die "gateway-env failed"
  docker network create "$prefix-unused" >/dev/null
  config=$(cd "$work" && docker compose config)
  grep -q 'FIRECRAWL_SELF_HOSTED_URL: http://firecrawl-local:3002' <<<"$config" || die "the old URL won"
  grep -q "FIRECRAWL_SELF_HOSTED_TOKEN: $token\$" <<<"$config" || die "the old token won"
  grep -q "name: ${prefix}-local_default\$" <<<"$config" || die "the old network won"
  pass "the appended lines win and name the container's network"
  before=$(local_container)
  cp "$local_dir/.env" "$work/installed.env"
  refused() { # description, a part of the value that must not be printed
    deploy_fails start
    [[ $(local_container) == "$before" ]] || die "$1 replaced the container"
    cmp -s "$local_dir/.env" "$work/installed.env" || die "$1 was installed"
    grep -qF -- "$2" "$work/deploy.log" && die "$1 reached the log"
    pass "start refuses $1 and leaves Local as it is"
  }
  # Compose would expand, cut or unquote these, or take the last of two lines.
  # shellcheck disable=SC2016
  {
    set_image "$prefix-local:ok" 'abc$defpart0123456789'
    refused "a token with a \$" defpart
    set_image "$prefix-local:ok" '0123456789abcdefgh$tailpart99'
    refused "a token that Compose would cut" tailpart99
    set_image "$prefix-local:ok" "'quotedpart-0123456789'"
    refused "a quoted token" quotedpart
  }
  set_image "$prefix-local:ok" shortpart
  refused "a short token" shortpart
  set_image "$prefix-local:ok"
  # shellcheck disable=SC2016
  echo 'export FIRECRAWL_LOCAL_TOKEN=secondpart$x0123456789' >>"$local_dir/.env.new"
  refused "a second token line" secondpart
  set_image "$prefix-local:ok"
  sed -i 's/$/\r/' "$local_dir/.env.new"
  deploy_ok start
  pass "start accepts Windows line endings"
  # gateway-env checks again what the running container got.
  sed -i 's/^FIRECRAWL_LOCAL_TOKEN=.*/FIRECRAWL_LOCAL_TOKEN=shortpart/' "$local_dir/.env"
  (cd "$local_dir" && docker compose up -d --no-build >/dev/null 2>&1)
  lines=$("$local_dir/deploy.sh" gateway-env 2>/dev/null) && die "gateway-env accepted a short token"
  [[ -z $lines ]] || die "gateway-env printed lines for a refused token"
  pass "gateway-env refuses a short token"
  ;;
retire)
  (cd "$old_dir" && docker compose up -d >/dev/null 2>&1)
  start_ok_local
  old_running() { [[ -n $(docker ps -q --filter "label=com.docker.compose.project=$prefix-old") ]]; }
  gateway_up() { (cd "$work" && docker compose up -d --force-recreate >/dev/null 2>&1); }

  gateway_env || die "gateway-env failed"
  echo "FIRECRAWL_SELF_HOSTED_TOKEN=wrong-token-0123456789" >>"$work/.env"
  gateway_up
  deploy_fails retire-old
  old_running || die "the old stack was stopped although the token is wrong"
  pass "a wrong token keeps the old stack"

  gateway_env || die "gateway-env failed"
  echo "FIRECRAWL_SELF_HOSTED_URL=http://$prefix-local-firecrawl-local-1:3002" >>"$work/.env"
  gateway_up
  deploy_fails retire-old
  old_running || die "the old stack was stopped although the gateway does not point at Local"
  pass "a gateway that does not point at Local keeps the old stack"

  gateway_env || die "gateway-env failed"
  gateway_up
  deploy_ok retire-old
  [[ -z $(containers_of "$prefix-old") ]] || die "the old stack is still there"
  [[ ! -e $old_dir/docker-compose.yml && ! -e $old_dir/.env ]] || die "the old files are still there"
  pass "the old stack is removed once the gateway reaches Local"
  deploy_ok retire-old
  pass "a second run does nothing"
  ;;
refresh)
  variant v1 ok 1
  variant same ok 1
  variant failed fail 2
  variant livefail livefail 2
  variant good ok 2
  docker tag "$prefix-local:v1" "$prefix-local:hash"
  next() { docker tag "$prefix-local:$1" "$prefix-local:hash-next"; }
  refresh() { "$1" refresh "$prefix-local:hash-next"; }

  next good
  refresh deploy_ok
  [[ -z $(local_container) ]] || die "a refresh before the first start created a container"
  pass "nothing is done before Local was proven"

  set_image "$prefix-local:hash"
  deploy_ok start
  before=$(local_container)
  unchanged() {
    [[ $(local_container) == "$before" ]] || die "$1 replaced the live container"
    [[ $(image_id "$prefix-local:hash") == "$(image_id "$prefix-local:v1")" ]] || die "$1 moved the tag"
    [[ -z $(containers_of "$prefix-local-trial") ]] || die "$1 left the trial behind"
  }
  next same
  refresh deploy_ok
  unchanged "an image with the same packages"
  pass "an image with the same packages is not used"

  deploy_ok refresh "$prefix-local:other-next"
  unchanged "a rebuild of another version"
  pass "a rebuild of another version is not used"

  next failed
  refresh deploy_fails
  unchanged "a failed trial"
  grep -q 'failed its trial' "$work/deploy.log" || die "the image did not fail in the trial"
  pass "an image that fails its trial never reaches the live container"

  next livefail
  refresh deploy_fails
  grep -q 'failed once live' "$work/deploy.log" || die "the image did not get past the trial"
  [[ $(running_image) == "$(image_id "$prefix-local:v1")" ]] || die "the previous image was not restored"
  healthy || die "the restored container is not healthy"
  assert_proven
  [[ $(image_id "$prefix-local:hash") == "$(image_id "$prefix-local:v1")" ]] || die "the tag was not restored"
  pass "an image that fails once live is replaced by the previous one"

  next good
  refresh deploy_ok
  [[ $(running_image) == "$(image_id "$prefix-local:good")" ]] || die "the new image is not live"
  grep -qx 'deploy: refreshed' "$work/deploy.log" || die "the swap was not reported"
  assert_proven
  [[ -z $(containers_of "$prefix-local-trial") ]] || die "the trial was left behind"
  before=$(local_container)
  deploy_ok start
  [[ $(local_container) == "$before" ]] || die "the next start replaced the refreshed container"
  pass "a good new image goes live and later starts keep it"
  ;;
esac
