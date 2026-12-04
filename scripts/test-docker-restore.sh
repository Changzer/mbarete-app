#!/usr/bin/env bash
set -Eeuo pipefail

project="mbarete-restore-test-$(date +%s)-$$"
port=3199
export AUTH_SECRET="ci-only-not-a-production-secret"
export DB_PASSWORD="ci-only-password"
export ADMIN_EMAIL="admin@example.com"
export ADMIN_PASSWORD="ci-only-password"
export APP_PORT_BIND="127.0.0.1:${port}:3000"

cleanup() {
  docker compose -p "$project" down --remove-orphans >/dev/null 2>&1 || true
  docker volume ls -q --filter "label=com.docker.compose.project=$project" | xargs -r docker volume rm >/dev/null 2>&1 || true
}
trap cleanup EXIT

wait_health() {
  local attempt=0
  while (( attempt < 60 )); do
    if curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 2
  done
  docker compose -p "$project" logs --no-color --tail=100 mbarete-app mbarete-db
  return 1
}

docker compose -p "$project" up -d --build
wait_health

docker compose -p "$project" exec -T mbarete-app sh -c 'printf original > /app/uploads/restore-marker.txt'
docker compose -p "$project" exec -T mbarete-app npx tsx scripts/backup-now.ts
backup="$(docker compose -p "$project" exec -T mbarete-app sh -c 'ls -1 /app/backups | sort | tail -n 1')"
[[ "$backup" =~ ^backup-[0-9]{8}-[0-9]{6}$ ]]

docker compose -p "$project" exec -T mbarete-app sh -c 'printf tampered > /app/uploads/restore-marker.txt; printf stale > /app/uploads/stale-file.txt'
docker compose -p "$project" stop mbarete-app
[ -z "$(docker compose -p "$project" ps --status running -q mbarete-app)" ]
docker compose -p "$project" run --rm -T mbarete-app npx tsx scripts/restore-backup.ts "/app/backups/$backup"
docker compose -p "$project" start mbarete-app
wait_health

[ "$(docker compose -p "$project" exec -T mbarete-app cat /app/uploads/restore-marker.txt)" = "original" ]
docker compose -p "$project" exec -T mbarete-app test ! -e /app/uploads/stale-file.txt
[ "$(docker compose -p "$project" exec -T mbarete-app cat /app/data/uploads.pre-restore/restore-marker.txt)" = "tampered" ]
[ "$(docker compose -p "$project" exec -T mbarete-app stat -c '%u:%g' /app)" = "0:0" ]
[ "$(docker compose -p "$project" exec -T mbarete-app stat -c '%u:%g' /app/uploads)" = "1001:1001" ]

docker compose -p "$project" stop mbarete-app
docker compose -p "$project" run --rm -T mbarete-app npx tsx scripts/backup-now.ts
[ -z "$(docker compose -p "$project" ps --status running -q mbarete-app)" ]
printf 'Docker restore and stopped-service backup passed\n'
