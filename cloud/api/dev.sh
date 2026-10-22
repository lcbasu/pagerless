#!/usr/bin/env bash
# One local wrangler session for the Workers that talk over bindings: pl-api is primary on :8787,
# ingest, core and deliver run as auxiliary workers (service bindings, DO script_name).
# Only configs that exist on this branch are included.
set -euo pipefail
cd "$(dirname "$0")"

# Local-only settings live in each worker's .dev.vars (gitignored). Create them once.
if [ -f ../deliver/dev.vars.example ] && [ ! -f ../deliver/.dev.vars ]; then
  cp ../deliver/dev.vars.example ../deliver/.dev.vars
  echo "[api] created cloud/deliver/.dev.vars from dev.vars.example (Mailpit, fake Twilio, push bridge)"
fi
if [ -f ../core/wrangler.jsonc ] && [ ! -f ../core/.dev.vars ]; then
  # AccountDO seals customer secrets under this key. A fresh random one per machine; never committed.
  printf 'SECRETS_MASTER_KEY=%s\n' "$(openssl rand -base64 32)" > ../core/.dev.vars
  echo "[api] created cloud/core/.dev.vars with a local SECRETS_MASTER_KEY"
fi

args=(-c wrangler.jsonc)
for w in ingest core deliver; do
  [ -f "../$w/wrangler.jsonc" ] && args+=(-c "../$w/wrangler.jsonc")
done
exec pnpm exec wrangler dev "${args[@]}" "$@"
