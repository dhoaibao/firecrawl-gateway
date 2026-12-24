#!/usr/bin/env bash
# Tests deploy.sh against a disposable copy of the gateway stack: its own project name,
# subnet, network, port (18080-18086) and image tags, with a mock in place of Firecrawl. It
# builds the images from this checkout and removes everything it started. Different scenarios
# can run at the same time. Needs Docker, Bun and curl.
#
# Usage: test-rollout.sh roll|broken|migrate|rollback|recover|drop|switch
set -euo pipefail

scenario=${1:?usage: test-rollout.sh roll|broken|migrate|rollback|recover|drop|switch}
src=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$src/../.." && pwd)
case $scenario in
roll) slot=0 ;;
broken) slot=1 ;;
migrate) slot=2 ;;
rollback) slot=3 ;;
recover) slot=4 ;;
drop) slot=5 ;;
switch) slot=6 ;;
*)
  echo "unknown scenario: $scenario" >&2
  exit 2
  ;;
esac
prefix=fc-rollout-test-$scenario
port=$((18080 + slot))
work=$(mktemp -d)
network=$prefix-firecrawl
# The network and settings a switch to another backend brings.
next_network=$prefix-local
extra_env=
load_pid=

unset COMPOSE_FILE COMPOSE_PROFILES
export COMPOSE_PROJECT_NAME=$prefix
export COMPOSE_ENV_FILES=test.env

compose() { (cd "$work" && docker compose "$@" </dev/null); }

cleanup() {
  status=$?
  # What a scenario never created must not stop the rest of the cleanup.
  set +e
  [[ -n $load_pid ]] && kill "$load_pid" 2>/dev/null
  if [[ -f $work/test.env ]]; then
    compose --profile tools down --volumes --remove-orphans --timeout 5 >/dev/null 2>&1
  fi
  docker rm -f "$prefix-mock" >/dev/null 2>&1
  docker network rm "$network" "$next_network" >/dev/null 2>&1
  docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$prefix-" |
    xargs -r docker image rm >/dev/null 2>&1
  rm -r "$work"
  exit "$status"
}
trap cleanup EXIT

die() {
  echo "FAIL: $*" >&2
  [[ -f $work/deploy.log ]] && tail -40 "$work/deploy.log" >&2
  exit 1
}
pass() { echo "ok: $*"; }

# Renamed into place, as the workflow does, because another deploy may be reading it.
# The subnet is from the range reserved for testing: Docker hands out 172.17-172.31 by itself.
write_env() { # tag
  cat >"$work/test.env.new" <<EOF
IMAGE_PREFIX=$prefix
IMAGE_TAG=$1
POSTGRES_PASSWORD=rollout-test
GATEWAY_PROXY_SUBNET=198.18.251.$((slot * 16))/28
GATEWAY_WEB_IP=198.18.251.$((slot * 16 + 10))
WEB_PORT=$port
FIRECRAWL_NETWORK=$network
FIRECRAWL_SELF_HOSTED_URL=http://mock:3002
FIRECRAWL_CLOUD_BASE_URL=http://mock:3002
PORT=8080
AUTH_ENABLED=false
FIRECRAWL_KEYS_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
CRON_SECRET=rollout-test
EOF
  # Appended last, so that they win, as the lines the workflow appends do.
  [[ -z $extra_env ]] || printf '%s\n' "$extra_env" >>"$work/test.env.new"
  mv "$work/test.env.new" "$work/test.env"
}

# One build of each image; the variants are small layers on top.
image() { # repository tag dockerfile-lines
  printf 'FROM %s-%s:base\n%b\n' "$prefix" "$1" "$3" |
    docker build -q -t "$prefix-$1:$2" -f - "$work/context" >/dev/null
}
build_images() {
  mkdir -p "$work/context"
  docker build -q --target api -t "$prefix-api:base" "$repo" >/dev/null
  docker build -q --target web -t "$prefix-web:base" "$repo" >/dev/null
  local serve="process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000)"
  local add_migration='USER root
RUN mkdir prisma/migrations/20990101000000_rollout_test && echo "CREATE TABLE rollout_test AS SELECT count(*) AS others FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = '"'"'client backend'"'"';" > prisma/migrations/20990101000000_rollout_test/migration.sql
USER bun'
  local tag
  for tag in a b; do image api "$tag" "LABEL variant=$tag"; done
  image api exit 'CMD ["bun", "-e", "process.exit(1)"]'
  image api hang "CMD [\"bun\", \"-e\", \"$serve\"]"
  image api mig "$add_migration"
  image api noswitch "LABEL variant=noswitch"
  # An image from before the gateway could send a token to the self-hosted backend.
  image api notoken 'USER root\nRUN grep -rl FIRECRAWL_SELF_HOSTED_TOKEN dist | xargs sed -i s/FIRECRAWL_SELF_HOSTED_TOKEN/REMOVED_TOKEN/g\nUSER bun'
  for tag in a b exit hang mig notoken; do docker tag "$prefix-web:base" "$prefix-web:$tag"; done
  # A web container from before the switch existed.
  image web noswitch 'USER root\nRUN sed -i /gateway-upstream/d /etc/nginx/conf.d/default.conf\nUSER 101'
}

setup() {
  # A copy of the compose file that reads test.env, so the test never creates a `.env`.
  sed 's/env_file: \.env$/env_file: test.env/' "$src/docker-compose.yml" >"$work/docker-compose.yml"
  grep -q 'env_file: \.env$' "$work/docker-compose.yml" && die "the compose copy still reads .env"
  cp "$src/deploy.sh" "$work/deploy.sh"
  sed "s/^const PORT = 18080;$/const PORT = $port;/" "$src/test-rollout.mjs" >"$work/test-rollout.mjs"
  grep -q "^const PORT = $port;" "$work/test-rollout.mjs" || die "the load test does not use port $port"
  docker network create "$network" >/dev/null
  build_images
  docker run -d --name "$prefix-mock" --network "$network" --network-alias mock \
    -v "$work/test-rollout.mjs:/mock.mjs:ro" "$prefix-api:base" bun /mock.mjs mock >/dev/null
}

# Runs deploy.sh for a tag, stamping each output line. Sets deploy_status, started, ended
# and rolled_at (0 when no finished roll was reported).
deploy() { # tag
  write_env "$1"
  if [[ -n $load_pid ]]; then
    touch "$work/stop.slow"
    sleep 0.5
  fi
  started=$(date +%s%3N)
  set +e
  "$work/deploy.sh" 2>&1 | while IFS= read -r line; do
    printf '%s %s\n' "$(date +%s%3N)" "$line"
  done >"$work/deploy.log"
  deploy_status=${PIPESTATUS[0]}
  set -e
  ended=$(date +%s%3N)
  rolled_at=$(awk '/deploy: gateway rolled/ {print $1; exit}' "$work/deploy.log")
  rolled_at=${rolled_at:-0}
  echo "$started $ended $rolled_at" >>"$work/deploys"
}
deploy_ok() {
  deploy "$1"
  [[ $deploy_status == 0 ]] || die "deploy of $1 exited $deploy_status"
}

containers() { # service
  docker ps -aq --filter "label=com.docker.compose.project=$prefix" \
    --filter "label=com.docker.compose.service=$1"
}
healthy() { [[ $(docker inspect -f '{{.State.Health.Status}}' "$1") == healthy ]]; }
image_of() { docker inspect -f '{{.Config.Image}}' "$1"; }

probe() {
  curl -fsS -m 10 -o /dev/null -H 'content-type: application/json' \
    -H "x-forwarded-for: 10.9.$((RANDOM % 250)).$((RANDOM % 250))" \
    -d '{"url":"https://example.com/"}' "http://127.0.0.1:$port/v2/scrape" 2>/dev/null
}
wait_for() { # description, seconds, command...
  local what=$1 deadline=$((SECONDS + $2))
  shift 2
  until "$@"; do
    ((SECONDS < deadline)) || die "timed out waiting for $what"
    sleep 1
  done
}

# Exactly one healthy gateway, with web and maintenance, all on the requested image.
assert_single() { # tag
  local gateway web maintenance
  mapfile -t gateway < <(containers gateway)
  [[ ${#gateway[@]} == 1 ]] || die "${#gateway[@]} gateway containers instead of one"
  wait_for "a healthy gateway" 60 healthy "${gateway[0]}"
  [[ $(image_of "${gateway[0]}") == "$prefix-api:$1" ]] || die "the gateway does not run $1"
  web=$(containers web)
  [[ $(image_of "$web") == "$prefix-web:$1" ]] || die "web does not run $1"
  maintenance=$(containers maintenance)
  [[ $(image_of "$maintenance") == "$prefix-api:$1" ]] || die "maintenance does not run $1"
  wait_for "an answer through web" 30 probe
  # The check docker-publish.yml makes after each deploy.
  compose exec -T gateway bun -e "fetch('http://127.0.0.1:8080/ready').then(r=>process.exit(r.status===200?0:1))" ||
    die "/ready failed through compose exec"
}

first_deploy() { # tag
  deploy_ok "$1"
  compose exec -T postgres psql -q -U gateway -d firecrawl_gateway -c \
    "INSERT INTO settings (key, value, updated_at) VALUES ('default_route_mode', 'self-hosted-only', now())"
  wait_for "an answer through web" 90 probe
  : >"$work/deploys"
}

start_load() {
  bun "$work/test-rollout.mjs" load "$work/load.json" "$work/stop" &
  load_pid=$!
  sleep 3
}
stop_load() {
  sleep 3
  touch "$work/stop"
  wait "$load_pid"
  load_pid=
  docker exec "$prefix-mock" bun -e \
    "fetch('http://127.0.0.1:3002/stats').then(r=>r.text()).then(t=>process.stdout.write(t))" \
    >"$work/stats.json"
}
check_load() { bun "$work/test-rollout.mjs" check "$work/load.json" "$work/stats.json" "$work/deploys" "$@"; }

setup

case $scenario in
roll)
  first_deploy a
  start_load
  for tag in b a b a b; do
    deploy_ok "$tag"
    assert_single "$tag"
    echo "deployed $tag: rolled=$([[ $rolled_at != 0 ]] && echo yes || echo no) in $(((ended - started) / 1000)) s"
  done
  stop_load
  check_load || die "requests were lost during a deploy"
  [[ $(grep -c ' 0$' "$work/deploys") == 0 ]] || die "a deploy did not roll the gateway"
  pass "five rolling deploys without a lost request"
  ;;
broken)
  first_deploy a
  before=$(containers gateway)
  start_load
  for tag in exit hang; do
    deploy "$tag"
    [[ $deploy_status != 0 ]] || die "a gateway that does not start was reported as deployed"
    [[ $(containers gateway) == "$before" ]] || die "the old gateway is not the only one after $tag"
    pass "a failed deploy of $tag exits non-zero and keeps the old gateway"
  done
  stop_load
  check_load --strict || die "requests were lost during a failed deploy"
  ;;
migrate)
  first_deploy a
  deploy_ok mig
  assert_single mig
  grep -q 'deploy: stopping first' "$work/deploy.log" ||
    grep -q 'Container .*gateway.* Stopped' "$work/deploy.log" || die "the gateway was not stopped"
  others=$(compose exec -T postgres psql -At -U gateway -d firecrawl_gateway -c 'SELECT others FROM rollout_test')
  [[ $others == 0 ]] || die "$others other database connection(s) while migrating"
  pass "a pending migration runs with the gateway stopped"
  ;;
rollback)
  first_deploy a
  deploy_ok mig
  : >"$work/deploys"
  start_load
  deploy_ok a
  assert_single a
  stop_load
  [[ $rolled_at != 0 ]] || die "the rollback did not roll the gateway"
  check_load || die "requests were lost during the rollback"
  pass "a rollback past an applied migration rolls the gateway"
  ;;
recover)
  first_deploy noswitch
  assert_single noswitch
  pass "a first deploy with no stack"
  deploy_ok a
  assert_single a
  pass "a web container that cannot switch"

  write_env hang
  compose up -d --no-deps gateway >/dev/null 2>&1
  deploy_ok b
  assert_single b
  pass "an unhealthy gateway"

  compose up -d --no-deps --no-recreate --scale gateway=2 gateway >/dev/null 2>&1
  second=$(docker inspect -f '{{.Name}}' "$(containers gateway | head -1)")
  # nginx reads $gateway itself, so the format string stays literal.
  # shellcheck disable=SC2016
  printf 'set $gateway http://%s:8080;\n' "${second#/}" |
    docker exec -i "$(containers web)" sh -c 'cat >/tmp/gateway-upstream.conf && nginx -s reload' >/dev/null 2>&1
  deploy_ok a
  assert_single a
  pass "two gateways left by an interrupted roll"
  ;;
drop)
  first_deploy a
  write_env mig
  # The reader quits, as a lost SSH connection does, just when the stack starts to stop.
  "$work/deploy.sh" 2>&1 | sed '/deploy: stopping first/q' >"$work/deploy.log" || true
  grep -q 'deploy: stopping first' "$work/deploy.log" || die "the connection was not dropped mid-deploy"
  assert_single mig
  pass "a deploy finishes after its connection is lost"

  "$work/deploy.sh" >"$work/first.log" 2>&1 &
  first=$!
  sleep 2
  deploy_ok mig
  wait "$first" || die "the first of two deploys failed"
  grep -q 'deploy: waiting' "$work/deploy.log" || die "the second deploy did not wait"
  assert_single mig
  pass "a second deploy waits for the first"
  ;;
switch)
  first_deploy a
  # The same mock answers on the new network, so that its request counts stay in one place.
  docker network create "$next_network" >/dev/null
  docker network connect --alias local "$next_network" "$prefix-mock"
  extra_env="FIRECRAWL_SELF_HOSTED_URL=http://local:3002
FIRECRAWL_SELF_HOSTED_TOKEN=rollout-test-token-0123456789
FIRECRAWL_NETWORK=$next_network"
  start_load
  deploy_ok b
  assert_single b
  stop_load
  [[ $rolled_at != 0 ]] || die "the switch did not roll the gateway"
  check_load || die "requests were lost during the switch"
  switched=$(containers gateway)
  networks=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$switched")
  grep -qx "$next_network" <<<"$networks" || die "the gateway did not join the new network"
  grep -qx "$network" <<<"$networks" && die "the gateway is still on the old network"
  pass "a switch of backend rolls the gateway without a lost request"

  deploy notoken
  [[ $deploy_status != 0 ]] || die "an image without token support was deployed with a token set"
  [[ $(containers gateway) == "$switched" ]] || die "the running gateway was replaced"
  wait_for "an answer through web" 30 probe
  pass "an image without token support is refused while the gateway keeps serving"
  ;;
esac
