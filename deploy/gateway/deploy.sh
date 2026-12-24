#!/usr/bin/env bash
# Deploys the images named in .env, from the directory that holds docker-compose.yml.
# .github/workflows/docker-publish.yml uploads this script and runs it after `compose pull`.
#
# It rolls the gateway when it safely can: a second gateway starts, and once it is ready `web`
# is pointed at it before the old one is stopped, so replacing the gateway loses no request.
# With a pending migration, or anything it cannot read, it stops first instead, which is a
# short outage. Either way `web` and `maintenance` are then replaced: `web` is away for under a
# second, or for up to 10 s while it still has requests, and longer ones are then cut.
set -euo pipefail
cd "$(dirname "$0")"

# One deploy at a time: one that lost its SSH connection may still be running.
exec 9<.
if ! flock -n 9; then
  echo "deploy: waiting for another deploy to finish"
  flock -w 600 9 || {
    echo "deploy: another deploy is still running"
    exit 1
  }
fi
# With `-p`, tee outlives a closed SSH connection, so the deploy finishes instead of dying at
# its next message, possibly with the stack stopped.
exec > >(
  umask 077
  exec tee -p last-deploy.log 9<&-
) 2>&1

# Never read stdin: piped into `bash -s`, a docker command would swallow the rest of the script.
compose() { docker compose "$@" </dev/null; }

state_of() { docker inspect -f '{{.State.Health.Status}} {{.RestartCount}}' "$1"; }
name_of() {
  local name
  name=$(docker inspect -f '{{.Name}}' "$1")
  echo "${name#/}"
}

web=
current=
reason=

# Sets `web` and `current`, or `reason` when the gateway cannot be rolled.
check_rollable() {
  local container
  web=$(compose ps -q web)
  if [[ -z $web ]]; then
    reason="web is not running"
    return
  fi
  if ! docker exec "$web" grep -q gateway-upstream /etc/nginx/conf.d/default.conf </dev/null; then
    reason="the running web cannot switch gateways"
    return
  fi
  for container in $(compose ps -q gateway); do
    [[ $(state_of "$container") == healthy* ]] && current=$container
  done
  if [[ -z $current ]]; then
    reason="no healthy gateway is running"
    return
  fi
  # Exits non-zero for pending, failed and diverged migrations, and when it cannot tell. A
  # database that is only ahead of the image (a rollback) passes.
  if ! compose --profile tools run --rm -T --no-deps migrate ./node_modules/.bin/prisma migrate status; then
    reason="migrations are pending or their status cannot be read"
  fi
}

# Points `web` at one gateway container by name, or back at the service name with no argument.
route_to() {
  if [[ -n ${1:-} ]]; then
    # nginx reads $gateway itself, so the format string stays literal.
    # shellcheck disable=SC2016
    printf 'set $gateway http://%s:8080;\n' "$1" |
      docker exec -i "$web" sh -c 'cat >/tmp/gateway-upstream.conf && nginx -t -q && nginx -s reload'
  else
    docker exec "$web" sh -c 'rm -f /tmp/gateway-upstream.conf && nginx -s reload' </dev/null
  fi
}

old=()

# Gateway containers that were not there before the roll.
added() {
  local container
  for container in $(compose ps -a -q gateway); do
    [[ " ${old[*]} " == *" $container "* ]] || echo "$container"
  done
}

# Runs when a roll fails before `web` was switched: the old gateway keeps serving.
undo_roll() {
  local container
  echo "deploy: the new gateway did not become ready; keeping the old one"
  for container in $(added); do
    docker logs --tail 50 "$container" || true
    docker rm -f "$container" >/dev/null || true
  done
  route_to || true
}

roll() {
  local container ids new deadline state
  # A stopped leftover would be started again by `--scale`, with its old image.
  for container in $(compose ps -a -q --status exited --status created --status dead gateway); do
    docker rm "$container" >/dev/null
  done
  # Everything not in this list counts as new and is removed when the roll fails, so it must
  # hold the gateway that is serving.
  ids=$(compose ps -a -q gateway)
  [[ $ids == *"$current"* ]] || exit 1
  mapfile -t old <<<"$ids"

  # Name the current gateway first: once a second one exists, `gateway` resolves to both.
  route_to "$(name_of "$current")"
  trap undo_roll EXIT
  compose up -d --no-deps --no-recreate --scale "gateway=$((${#old[@]} + 1))" gateway
  new=$(added)

  deadline=$((SECONDS + 120))
  while true; do
    state=$(state_of "$new")
    [[ $state == healthy* ]] && break
    # A restart count means it crashed; waiting longer will not help.
    if [[ $state != *" 0" ]] || ((SECONDS >= deadline)); then
      exit 1
    fi
    sleep 1
  done
  docker exec "$web" wget -q -O /dev/null "http://$(name_of "$new"):8080/ready" </dev/null

  route_to "$(name_of "$new")"
  trap - EXIT
  # Let requests that nginx had already sent to the old gateway arrive before it stops
  # listening; it then finishes them within its stop_grace_period.
  sleep 5
  for container in "${old[@]}"; do
    docker stop "$container" >/dev/null
    docker rm "$container" >/dev/null
  done
  route_to
  echo "deploy: gateway rolled"
}

stop_first() {
  echo "deploy: stopping first: $reason"
  # `maintenance` ignores SIGTERM and takes the full 10 s to stop, so stop it while the rest
  # still serves.
  compose stop maintenance
  # Removed, not just stopped, so that no leftover upstream file can outlive its gateway.
  compose rm --stop --force web
  # Quiesce every database user before migrating (RELEASING.md: stop the API first). If
  # migrate fails the services stay stopped; fix forward or redeploy an earlier tag.
  compose stop gateway
  compose --profile tools run --rm -T migrate
}

# The compose file runs `bun`, which images older than sha-81186f6 do not have. Fail here,
# while the running stack is still up, instead of after it has been stopped.
compose --profile tools run --rm -T --no-deps migrate bun --version

# An image from before FIRECRAWL_SELF_HOSTED_TOKEN would start and then have every request
# refused by a backend that requires it. The shell inside the container expands the variables.
# shellcheck disable=SC2016
if ! compose --profile tools run --rm -T --no-deps migrate \
  sh -c '[ -z "$FIRECRAWL_SELF_HOSTED_TOKEN" ] || grep -rqs FIRECRAWL_SELF_HOSTED_TOKEN dist'; then
  echo "deploy: this image cannot send FIRECRAWL_SELF_HOSTED_TOKEN; deploy a newer tag"
  exit 1
fi

check_rollable
if [[ -z $reason ]]; then
  echo "deploy: rolling the gateway"
  roll
else
  stop_first
fi

# Compose starts no replacement until every old container has stopped. `maintenance` takes
# 10 s, which would otherwise be added to the time `web` is away.
compose stop maintenance

if ! compose up -d --remove-orphans --wait --wait-timeout 120; then
  compose ps
  compose logs --tail 50 gateway web
  exit 1
fi
compose ps
