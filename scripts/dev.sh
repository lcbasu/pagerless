#!/usr/bin/env bash
# Starts the full local stack. Each piece is added by its owning package.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/dev-mailpit.sh
echo "dev stack: pieces are wired in as packages land (see CLAUDE.md, Local ports)."
