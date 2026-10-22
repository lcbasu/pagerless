#!/usr/bin/env bash
# One local wrangler session for the Workers that talk over bindings: pl-api is primary on :8787,
# ingest, core and deliver run as auxiliary workers (service bindings, DO script_name).
# Only configs that exist on this branch are included.
set -euo pipefail
cd "$(dirname "$0")"
args=(-c wrangler.jsonc)
for w in ingest core deliver; do
  [ -f "../$w/wrangler.jsonc" ] && args+=(-c "../$w/wrangler.jsonc")
done
exec pnpm exec wrangler dev "${args[@]}" "$@"
