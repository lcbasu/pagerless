#!/usr/bin/env bash
# Starts the full local stack. Each piece is added by its owning package.
#   Ctrl-C stops everything this script started (each piece runs in its own process group).
#   SEED=0 skips seeding; DEV_ONLY="fake-host fake-twilio" starts just those pieces.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
./scripts/dev-mailpit.sh

set -m # job control: every background piece gets its own process group, so cleanup kills its children too
PIDS=()
cleanup() {
  trap - INT TERM EXIT
  echo "[dev] stopping…"
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] && kill -TERM -- "-$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

wanted() { [ -z "${DEV_ONLY:-}" ] || [[ " $DEV_ONLY " == *" $1 "* ]]; }

port_free() {
  if lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "[dev] port $1 is already in use (needed by $2). Stop that process first:" >&2
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >&2 || true
    exit 1
  fi
}

# start NAME PORT CMD... : runs CMD in the background with every output line prefixed by [NAME].
start() {
  local name=$1 port=$2
  shift 2
  wanted "$name" || return 0
  [ "$port" = "-" ] || port_free "$port" "$name"
  # Lines a piece already prefixes with its own [name] are passed through as is.
  ( "$@" 2>&1 | awk -v p="[$name]" '{ if (index($0, p) == 1) print $0; else print p " " $0; fflush() }' ) &
  PIDS+=("$!")
}

wait_http() { # wait_http URL NAME [SECONDS]
  local url=$1 name=$2 secs=${3:-60}
  for _ in $(seq 1 "$secs"); do
    curl -s -o /dev/null -m 2 "$url" && return 0
    sleep 1
  done
  echo "[dev] $name did not come up at $url within ${secs}s" >&2
  return 1
}

# ---- dev/ stand-ins (task 19) ----
# fake-twilio accepts the dev account plus the watchdog's account from its .dev.vars.
WATCHDOG_VARS=cloud/watchdog/.dev.vars
if [ -d cloud/watchdog ] && [ ! -f "$WATCHDOG_VARS" ] && [ -f cloud/watchdog/dev.vars.example ]; then
  cp cloud/watchdog/dev.vars.example "$WATCHDOG_VARS"
  echo "[dev] created $WATCHDOG_VARS from dev.vars.example"
fi
dev_var() { [ -f "$WATCHDOG_VARS" ] && sed -n "s/^$1=//p" "$WATCHDOG_VARS" | tail -1 || true; }
TWILIO_ACCOUNTS="AC00000000000000000000000000000001:fake-twilio-dev-token"
WD_SID=$(dev_var TWILIO_ACCOUNT_SID)
WD_TOKEN=$(dev_var TWILIO_AUTH_TOKEN)
if [ -n "$WD_SID" ] && [ -n "$WD_TOKEN" ]; then TWILIO_ACCOUNTS="$TWILIO_ACCOUNTS,$WD_SID:$WD_TOKEN"; fi

start fake-host 3200 pnpm --silent --filter @pagerless/fake-host start
start fake-twilio 3300 env FAKE_TWILIO_ACCOUNTS="$TWILIO_ACCOUNTS" pnpm --silent --filter @pagerless/fake-twilio start
start push-bridge 3400 pnpm --silent --filter @pagerless/push-bridge start

# ---- api (cloud/api, :8787) and seed: the shop and watchdog read the keys the seed writes ----
if [ -f cloud/api/package.json ]; then
  start api 8787 pnpm --silent --filter @pagerless/api dev
  if [ "${SEED:-1}" != "0" ] && wanted seed; then
    wait_http http://localhost:3200/health fake-host 30
    if wait_http http://localhost:8787 api 90; then
      pnpm --silent --filter @pagerless/seed seed 2>&1 | awk '{ print "[seed] " $0; fflush() }' ||
        echo "[dev] seed failed (see above); the shop runs with reporting off until it succeeds" >&2
    fi
  fi
else
  echo "[dev] cloud/api not on this branch yet: skipping api and seed"
fi

# The shop loads pagerless/auto from sdk/js/dist (git-ignored); build it first or the shop exits at import.
if wanted sample-shop && [ -f sdk/js/package.json ]; then
  pnpm --silent --filter pagerless build 2>&1 | awk '{ print "[sdk-js] " $0; fflush() }' ||
    echo "[dev] sdk/js build failed (see above); the shop cannot load pagerless/auto" >&2
fi
start sample-shop 3100 pnpm --silent --filter @pagerless/sample-shop start
if [ -f cloud/watchdog/package.json ]; then
  start watchdog 8790 pnpm --silent --filter @pagerless/watchdog dev
fi

# apps/web on :5180; proxies /v1 and /mcp to cloud/api on :8787. WEB_MOCK=1 uses the in-memory mock api.
if [ "${WEB_MOCK:-0}" = "1" ]; then
  start web 5180 pnpm --filter @pagerless/web dev:mock
else
  start web 5180 pnpm --filter @pagerless/web dev
fi

cat <<EOF
[dev] up:
  dashboard    http://localhost:5180
  shop         http://localhost:3100      traffic: pnpm --filter @pagerless/sample-shop traffic -- --rate 20
  fake host    http://localhost:3200/_control/state
  fake Twilio  http://localhost:3300      (calls, Press 1)
  push bridge  http://localhost:3400/pushes
  watchdog     http://localhost:8790
  mail         http://localhost:8025
[dev] Ctrl-C to stop.
EOF
wait
