#!/usr/bin/env bash
# Ensures the ONE shared local Mailpit for every project on this machine is running.
#   Inbox (UI + API): http://localhost:8025    SMTP: localhost:1025
# The same container also listens on older per-project ports (1035/8035, 11025/18025,
# 51025/58025) so branches that still use them land in the same inbox.
# The inbox (8025 and its aliases) listens on this Mac only, so sign-in codes are never readable
# from the LAN. SMTP (1025) is published on all interfaces so containers can send via
# host.docker.internal:1025; it only accepts mail, it cannot read any.
# Idempotent: starts the existing container, or creates it once. Never runs a second Mailpit.
set -euo pipefail

NAME=dev-mailpit
IMAGE='axllent/mailpit:v1.31.3@sha256:ed9b00c609e77e99c79b93f1178255ebc271868920f2c69a8d166bd5634ed10d'

if docker container inspect "$NAME" >/dev/null 2>&1; then
  docker start "$NAME" >/dev/null
else
  docker volume create dev-mailpit-data >/dev/null
  docker run -d --name "$NAME" --restart unless-stopped \
    -p 1025:1025 -p 1035:1025 -p 11025:1025 -p 51025:1025 \
    -p 127.0.0.1:8025:8025 -p 127.0.0.1:8035:8025 -p 127.0.0.1:18025:8025 -p 127.0.0.1:58025:8025 \
    -v dev-mailpit-data:/data \
    -e MP_DATABASE=/data/mailpit.db -e MP_MAX_MESSAGES=5000 \
    -e MP_SMTP_AUTH_ACCEPT_ANY=1 -e MP_SMTP_AUTH_ALLOW_INSECURE=1 \
    -e MP_UI_TITLE="Local dev mail (all projects)" \
    --label dev.shared=mailpit \
    "$IMAGE" >/dev/null
fi

for _ in $(seq 1 30); do
  if curl -fsS -m 2 http://localhost:8025/api/v1/info >/dev/null 2>&1; then
    echo "Shared Mailpit ready: http://localhost:8025 (SMTP localhost:1025)"
    exit 0
  fi
  sleep 1
done
echo "Shared Mailpit did not become ready on :8025. Check: docker logs $NAME" >&2
exit 1
