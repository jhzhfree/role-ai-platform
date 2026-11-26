#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/init.mjs
# A restrictive host umask can hide these public migrations from the container user.
chmod 0755 db
chmod 0644 db/*.sql db/00-role.sh
if [[ -z "${DOCKER_HOST:-}" && -S /run/codex-docker/docker.sock ]]; then
  export DOCKER_HOST=unix:///run/codex-docker/docker.sock
fi
docker compose up -d --wait --wait-timeout 90
npm ci --no-audit --no-fund
npm run build
exec node scripts/services.mjs

