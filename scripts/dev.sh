#!/usr/bin/env bash
# Starts the full local stack. Each piece is added by its owning package.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/dev-mailpit.sh

# Long-running pieces: started in the background, stopped together on exit.
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT INT TERM

# apps/web on :5180; proxies /v1 and /mcp to cloud/api on :8787. WEB_MOCK=1 uses the in-memory mock api.
if [ "${WEB_MOCK:-0}" = "1" ]; then
  pnpm --filter @pagerless/web dev:mock &
else
  pnpm --filter @pagerless/web dev &
fi
pids+=($!)

echo "dev stack: pieces are wired in as packages land (see CLAUDE.md, Local ports)."
wait
