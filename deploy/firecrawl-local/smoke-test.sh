#!/usr/bin/env bash
# Builds and runs this stack under its own project name, port and throwaway token, then
# checks scraping, token enforcement and the health check. Needs Docker, curl, jq, openssl
# and internet access. Its containers, network and image tag are removed on exit; the build
# cache stays.
set -euo pipefail

dir=$(cd "$(dirname "$0")" && pwd)
export FIRECRAWL_LOCAL_TOKEN="smoke-$(openssl rand -hex 24)"
export FIRECRAWL_LOCAL_PORT="${SMOKE_PORT:-3013}"
export FIRECRAWL_LOCAL_IMAGE=firecrawl-local:smoke
export HEALTH_INTERVAL=3s
export HEALTH_PROBE_INTERVAL_SECONDS=0
export HEALTH_RESTART_AFTER_FAILURES=0
export HEALTH_PROBE_URL=https://quotes.toscrape.com/js/
base="http://127.0.0.1:$FIRECRAWL_LOCAL_PORT"

compose() {
  docker compose -p firecrawl-local-smoke -f "$dir/docker-compose.yml" \
    --env-file "$dir/.env.example" "$@"
}
cleanup() {
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$FIRECRAWL_LOCAL_IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

die() {
  echo "FAIL: $*" >&2
  compose ps --all >&2 || true
  compose logs --no-log-prefix --tail 50 >&2 || true
  exit 1
}
pass() { echo "ok: $*"; }

up() { compose up -d --wait --wait-timeout 120 "$@" >/dev/null 2>&1; }
cid() { compose ps -q firecrawl-local; }
inspect() { docker inspect -f "$1" "$(cid)"; }

# The token goes through stdin so it never shows up in a process listing.
scrape() {
  printf 'Authorization: Bearer %s\n' "$FIRECRAWL_LOCAL_TOKEN" |
    curl -sS -m 60 -H @- -H 'Host: firecrawl-local:3002' \
      -H 'Content-Type: application/json' -d "$1" "$base/v2/scrape"
}

expect_js_page() {
  scrape '{"url":"https://quotes.toscrape.com/js/"}' |
    jq -e '.success and (.data.markdown | test("Einstein"))' >/dev/null ||
    die "the JavaScript page was not rendered"
}

# SIGSTOP leaves the server running but silent, like a hang.
hang_server() {
  compose exec -T firecrawl-local bash -c '
    for p in /proc/[0-9]*; do
      [[ $(cat "$p/comm" 2>/dev/null) == firecrawl-local ]] && exec kill -STOP "${p#/proc/}"
    done
    exit 1'
}

wait_for() { # description, seconds, command...
  local what=$1 deadline=$((SECONDS + $2))
  shift 2
  until "$@"; do
    ((SECONDS < deadline)) || die "timed out waiting for $what"
    sleep 2
  done
}
is_unhealthy() { [[ $(inspect '{{.State.Health.Status}}') == unhealthy ]]; }
restarted_and_healthy() {
  [[ $(inspect '{{.RestartCount}} {{.State.Health.Status}}') =~ ^[1-9][0-9]*\ healthy$ ]]
}

compose build || die "the image did not build"
up || die "the stack did not become healthy"
pass "stack is healthy"

scrape '{"url":"https://books.toscrape.com/","formats":["markdown","html","rawHtml","links"]}' |
  jq -e '.success and (.data.markdown | length > 0) and (.data.html | length > 0)
    and (.data.rawHtml | length > 0) and (.data.links | length > 0)' >/dev/null ||
  die "the static page did not return all four formats"
pass "static page returns markdown, html, rawHtml and links"

expect_js_page
pass "JavaScript page is rendered"

status=$(curl -sS -m 10 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com"}' "$base/v2/scrape")
[[ $status == 401 ]] || die "a request without the token got $status"
pass "a request without the token gets 401"

processes=$(docker top "$(cid)")
grep -q chromium <<<"$processes" || die "Chrome is not running"
grep -q -- --no-sandbox <<<"$processes" && die "Chrome runs without its sandbox"
pass "Chrome runs with its sandbox"

output=$(compose exec -T -e HEALTH_PROBE_TIMEOUT_SECONDS=1 firecrawl-local healthcheck) &&
  die "a render that got no answer was reported healthy: $output"
[[ $output == *"browser scrape"* ]] || die "unexpected health check output: $output"
pass "a render that gets no answer fails the health check"

hang_server || die "could not stop the server process"
wait_for "the unhealthy state" 90 is_unhealthy
sleep 10
[[ $(inspect '{{.RestartCount}} {{.State.Running}}') == "0 true" ]] ||
  die "the container was restarted although auto-restart is off"
pass "a hung server is reported unhealthy and not restarted with auto-restart off"

export HEALTH_RESTART_AFTER_FAILURES=1
up --force-recreate || die "the stack did not become healthy with auto-restart on"
hang_server || die "could not stop the server process"
wait_for "the automatic restart" 120 restarted_and_healthy
expect_js_page
pass "a hung server is restarted and scrapes again"

export HEALTH_PROBE_URL=https://probe.invalid/
up --force-recreate || die "an unreachable probe page made the stack unhealthy"
output=$(compose exec -T firecrawl-local healthcheck) || die "the health check failed: $output"
[[ $output == *skipped* ]] || die "the probe was not reported as skipped: $output"
sleep 10
[[ $(inspect '{{.RestartCount}} {{.State.Health.Status}}') == "0 healthy" ]] ||
  die "an unreachable probe page was counted as a failure"
pass "an unreachable probe page is skipped and never restarts the container"

echo "all checks passed"
