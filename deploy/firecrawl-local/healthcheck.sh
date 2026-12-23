#!/usr/bin/env bash
# Docker health check for Firecrawl Local. /health stays "ok" when Chrome is broken, so this
# also renders a real page and requires markdown without a warning. A passing render is
# trusted for HEALTH_PROBE_INTERVAL_SECONDS; a failing one is retried on the next run.
#
# HEALTH_RESTART_AFTER_FAILURES=0 only reports. N above 0 stops the container after N failures
# in a row, and the Compose restart policy starts it again.
set -u

base=http://127.0.0.1:3002
state=/run/health
probe_url=${HEALTH_PROBE_URL:-https://quotes.toscrape.com/js/}
interval=${HEALTH_PROBE_INTERVAL_SECONDS:-300}
restart_after=${HEALTH_RESTART_AFTER_FAILURES:-0}
# Keep it under 40: the whole check has to finish within the 60 s Compose timeout.
probe_timeout=${HEALTH_PROBE_TIMEOUT_SECONDS:-30}

# The token goes through stdin so it never shows up in a process listing.
api() {
  printf 'Authorization: Bearer %s\n' "$FIRECRAWL_LOCAL_TOKEN" | curl -sS -H @- "$@"
}

server_pid() {
  local p
  for p in /proc/[0-9]*; do
    if [[ $(cat "$p/comm" 2>/dev/null) == firecrawl-local ]]; then
      echo "${p#/proc/}"
    fi
  done
}

fail() {
  local failures
  failures=$(($(cat "$state/failures" 2>/dev/null || echo 0) + 1))
  echo "$failures" >"$state/failures"
  echo "$1 (failure $failures)"
  if ((restart_after > 0 && failures >= restart_after)); then
    { echo "healthcheck: $1; restarting after $failures failures" >/proc/1/fd/1; } 2>/dev/null
    # PID 1 is the init process from `init: true`; it forwards TERM and exits with the server.
    kill -TERM 1
    sleep 5
    # A hung server never handles TERM.
    for pid in $(server_pid); do kill -KILL "$pid"; done
  fi
  exit 1
}

api -f -m 5 -o /dev/null "$base/health" || fail "/health did not answer"

now=$(date +%s)
passed_at=$(cat "$state/passed_at" 2>/dev/null || echo 0)
if ((now - passed_at >= interval)); then
  request=$(jq -nc --arg url "$probe_url" '{url: $url, waitFor: 1000}')
  response=$(api -m "$probe_timeout" -H 'Content-Type: application/json' -d "$request" \
    "$base/v2/scrape") || response=
  # Test for a response first: jq 1.6 exits 0 on empty input, which would pass a timeout.
  if [[ -n $response ]] && jq -e '.success == true and (.data.markdown // "" | length > 0)
    and (.data.warning // .warning) == null' <<<"$response" >/dev/null 2>&1; then
    echo "$now" >"$state/passed_at"
  elif curl -fsS -m 10 -o /dev/null "$probe_url"; then
    fail "browser scrape of the probe page failed"
  else
    # An outage of the probe page says nothing about this container, so nothing is counted.
    echo "probe page unreachable, skipped"
    exit 0
  fi
fi

rm -f "$state/failures"
echo ok
