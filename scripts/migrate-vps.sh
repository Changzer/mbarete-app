#!/usr/bin/env bash
# Migrate a complete Mbarete installation from Tokyo to a mainland VPS.
#
# Default: back up Tokyo and prove the restore in an isolated Docker project on
# the mainland. The live mainland app, database and uploads are NOT touched.
# Set CUTOVER=1 only with BACKUP_NAME from a snapshot made while Tokyo stayed
# stopped. Rehearsal can create a fresh snapshot automatically; cutover cannot.
#
# Example (run on the mainland VPS):
#   TOKYO_SSH=mbarete@203.0.113.10 bash scripts/migrate-vps.sh
#   TOKYO_SSH=mbarete@203.0.113.10 BACKUP_NAME=backup-YYYYMMDD-HHMMSS CUTOVER=1 bash scripts/migrate-vps.sh
#
# Optional settings:
#   MAINLAND_APP_DIR   Live app checkout on this VPS (/opt/mbarete-app)
#   TOKYO_APP_DIR      App checkout on Tokyo (defaults to MAINLAND_APP_DIR)
#   MIGRATION_STAGE    Staging directory (/var/tmp/mbarete-migration-<UTC>)
#   BACKUP_NAME        Reuse backup-YYYYMMDD-HHMMSS instead of a new snapshot
#   SOURCE_BACKUP_DIR  Tokyo backup directory (normally auto-detected)
#   LOCAL_BACKUP_DIR   Mainland backup directory (normally auto-detected)
#   REHEARSE_PROJECT   Isolated Compose project name (default: generated)
#   REHEARSE_PORT      Loopback port for rehearsal (3100)
#   LIVE_HEALTH_URL    Live health endpoint (default: http://127.0.0.1:3000/api/health)
#   CONTAINER_BACKUP_DIR  Rollback snapshots inside the container (/app/backups)
#   ENV_MODE           "mainland" keeps this VPS's .env; "source" copies Tokyo's
#   PAUSE_SOURCE_FOR_BACKUP=1  Pause Tokyo only while its fresh snapshot is made
#   STOP_SOURCE_AFTER_CUTOVER=1  Stop Tokyo only after mainland is healthy
#   ROLLBACK=1         Restore the mainland's pre-cutover backup on failure

set -Eeuo pipefail

SOURCE="${TOKYO_SSH:-}"
APP_DIR="${MAINLAND_APP_DIR:-/opt/mbarete-app}"
SOURCE_APP_DIR="${TOKYO_APP_DIR:-$APP_DIR}"
STAGE="${MIGRATION_STAGE:-/var/tmp/mbarete-migration-$(date -u +%Y%m%d-%H%M%S)}"
BACKUP_NAME="${BACKUP_NAME:-}"
SOURCE_BACKUP_DIR="${SOURCE_BACKUP_DIR:-}"
LOCAL_BACKUP_DIR="${LOCAL_BACKUP_DIR:-}"
REHEARSE_PROJECT="${REHEARSE_PROJECT:-mbarete-migration-$(date -u +%Y%m%d-%H%M%S)}"
REHEARSE_PORT="${REHEARSE_PORT:-3100}"
REHEARSE_HEALTH_URL="${REHEARSE_HEALTH_URL:-http://127.0.0.1:${REHEARSE_PORT}/api/health}"
LIVE_HEALTH_URL="${LIVE_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
CONTAINER_BACKUP_DIR="${CONTAINER_BACKUP_DIR:-/app/backups}"
ENV_MODE="${ENV_MODE:-mainland}"
CUTOVER="${CUTOVER:-0}"
PAUSE_SOURCE_FOR_BACKUP="${PAUSE_SOURCE_FOR_BACKUP:-1}"
STOP_SOURCE_AFTER_CUTOVER="${STOP_SOURCE_AFTER_CUTOVER:-0}"
ROLLBACK="${ROLLBACK:-1}"
SOURCE_PAUSED=0
SOURCE_RESTORED=0

log() { printf '[migrate] %s\n' "$*"; }
die() { printf '[migrate] STOPPED: %s\n' "$*" >&2; exit 1; }

# Optional command hooks for isolated migration rehearsals. Production uses the
# real commands; tests source functions with these same names instead.
if [ -n "${MIGRATION_HOOKS:-}" ]; then
  [ -f "$MIGRATION_HOOKS" ] || die "MIGRATION_HOOKS file not found: $MIGRATION_HOOKS"
  # shellcheck source=/dev/null
  source "$MIGRATION_HOOKS"
fi

for tool in ssh rsync docker git curl sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required on the mainland VPS"
done
docker compose version >/dev/null 2>&1 || die "docker compose v2 is required on the mainland VPS"
[ -n "$SOURCE" ] || die "set TOKYO_SSH=user@tokyo-host"
[[ "$SOURCE" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$ ]] || die "TOKYO_SSH must be user@host"
for value in "$APP_DIR" "$SOURCE_APP_DIR" "$STAGE" "$SOURCE_BACKUP_DIR" "$LOCAL_BACKUP_DIR" "$CONTAINER_BACKUP_DIR"; do
  if [ -n "$value" ]; then
    [[ "$value" =~ ^([A-Za-z]:)?[A-Za-z0-9_./~-]+$ ]] || die "paths may contain only letters, digits, dot, slash, underscore, dash and tilde: $value"
  fi
done
[[ "$REHEARSE_PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "invalid REHEARSE_PROJECT"
[[ "$REHEARSE_PORT" =~ ^[0-9]+$ ]] || die "REHEARSE_PORT must be numeric"
(( REHEARSE_PORT >= 1024 && REHEARSE_PORT <= 65535 )) || die "REHEARSE_PORT must be 1024–65535"
[[ "$REHEARSE_HEALTH_URL" =~ ^https?:// ]] || die "REHEARSE_HEALTH_URL must be an HTTP URL"
[[ "$LIVE_HEALTH_URL" =~ ^https?:// ]] || die "LIVE_HEALTH_URL must be an HTTP URL"
for flag in "$CUTOVER" "$PAUSE_SOURCE_FOR_BACKUP" "$STOP_SOURCE_AFTER_CUTOVER" "$ROLLBACK"; do
  [[ "$flag" =~ ^[01]$ ]] || die "boolean flags must be 0 or 1"
done
[[ "$ENV_MODE" == "mainland" || "$ENV_MODE" == "source" ]] || die "ENV_MODE must be mainland or source"
[ -f "$APP_DIR/docker-compose.yml" ] || die "no docker-compose.yml in MAINLAND_APP_DIR ($APP_DIR)"
[ -d "$APP_DIR/.git" ] || die "MAINLAND_APP_DIR must be a git checkout"
[ -z "$(git -C "$APP_DIR" status --porcelain)" ] || die "mainland app has uncommitted changes; commit or stash them first"
MAINLAND_COMMIT="$(git -C "$APP_DIR" rev-parse HEAD)"
if [ "$CUTOVER" = "1" ] && [ -z "$BACKUP_NAME" ]; then
  die "CUTOVER=1 requires BACKUP_NAME from a snapshot taken while Tokyo was stopped"
fi

cleanup() {
  if [ -f "$STAGE/app/docker-compose.yml" ]; then
    (
      cd "$STAGE/app"
      docker compose -p "$REHEARSE_PROJECT" stop >/dev/null 2>&1 || true
    )
  fi
  if [ "$SOURCE_PAUSED" = "1" ] && [ "$SOURCE_RESTORED" = "0" ]; then
    remote "cd '$SOURCE_APP_DIR' && docker compose start mbarete-app" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

remote() {
  ssh -o BatchMode=yes -o ConnectTimeout=15 "$SOURCE" "$@"
}

latest_backup() {
  local root="$1" name
  name="$(ls -1d "$root"/backup-* 2>/dev/null | sort -r | head -n 1 | xargs -r basename)"
  [[ "$name" =~ ^backup-[0-9]{8}-[0-9]{6}$ ]] || return 1
  [ -f "$root/$name/manifest.json" ] || return 1
  printf '%s\n' "$name"
}

backup_volume_path() {
  local vol path
  for vol in mbarete-app_mbarete-backups mbarete_mbarete-backups; do
    path="$(docker volume inspect -f '{{.Mountpoint}}' "$vol" 2>/dev/null || true)"
    if [ -n "$path" ] && [ -d "$path" ]; then
      printf '%s\n' "$path"
      return 0
    fi
  done
  return 1
}

wait_health() {
  local url="$1" attempt=0
  while (( attempt < 60 )); do
    if curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then
      return 0
    fi
    attempt=$((attempt + 1))
    sleep 2
  done
  return 1
}

if [ -z "$BACKUP_NAME" ]; then
  if [ "$PAUSE_SOURCE_FOR_BACKUP" = "1" ]; then
    log "pausing Tokyo briefly for a consistent database and upload snapshot"
    remote "cd '$SOURCE_APP_DIR' && docker compose stop mbarete-app"
    SOURCE_PAUSED=1
  fi
  log "creating a fresh backup on Tokyo"
  if [ "$PAUSE_SOURCE_FOR_BACKUP" = "1" ]; then
    remote "cd '$SOURCE_APP_DIR' && docker compose run --rm -T mbarete-app npx tsx scripts/backup-now.ts"
  else
    remote "cd '$SOURCE_APP_DIR' && docker compose exec -T mbarete-app npx tsx scripts/backup-now.ts"
  fi
fi

SOURCE_COMMIT="$(remote "cd '$SOURCE_APP_DIR' && git rev-parse HEAD")"
[[ "$SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "could not determine Tokyo's app commit"
[ -z "$(remote "cd '$SOURCE_APP_DIR' && git status --porcelain")" ] || die "Tokyo app has uncommitted changes; commit or stash them first"
if [ "$CUTOVER" = "1" ]; then
  [ -z "$(remote "cd '$SOURCE_APP_DIR' && docker compose ps --status running -q mbarete-app")" ] || die "Tokyo's app must remain stopped throughout cutover"
fi

if [ -z "$SOURCE_BACKUP_DIR" ]; then
  SOURCE_BACKUP_DIR="$(remote 'for vol in mbarete-app_mbarete-backups mbarete_mbarete-backups; do path=$(docker volume inspect -f "{{.Mountpoint}}" "$vol" 2>/dev/null || true); if [ -n "$path" ] && [ -d "$path" ]; then printf "%s" "$path"; break; fi; done')"
fi
[ -n "$SOURCE_BACKUP_DIR" ] || die "could not find Tokyo's backup directory; set SOURCE_BACKUP_DIR"
if [ -z "$BACKUP_NAME" ]; then
  BACKUP_NAME="$(remote "ls -1d '$SOURCE_BACKUP_DIR'/backup-* 2>/dev/null | sort -r | head -n 1 | xargs -r basename")"
fi
[[ "$BACKUP_NAME" =~ ^backup-[0-9]{8}-[0-9]{6}$ ]] || die "invalid BACKUP_NAME: $BACKUP_NAME"
remote "test -f '$SOURCE_BACKUP_DIR/$BACKUP_NAME/manifest.json'" || die "Tokyo snapshot is missing its manifest"

log "copying $BACKUP_NAME from Tokyo to $STAGE"
mkdir -p "$STAGE/$BACKUP_NAME"
rsync -aH --delete --partial "$SOURCE:$SOURCE_BACKUP_DIR/$BACKUP_NAME/" "$STAGE/$BACKUP_NAME/"
(
  cd "$STAGE/$BACKUP_NAME"
  sha256sum -c SHA256SUMS >/dev/null
) || die "snapshot checksum verification failed on the mainland VPS"
if [ "$SOURCE_PAUSED" = "1" ]; then
  log "restarting Tokyo after the snapshot was copied and verified"
  remote "cd '$SOURCE_APP_DIR' && docker compose start mbarete-app"
  SOURCE_RESTORED=1
fi

log "copying the Tokyo application at $SOURCE_COMMIT (configuration: $ENV_MODE)"
mkdir -p "$STAGE/app"
rsync -a --delete \
  --exclude=.env --exclude=node_modules --exclude=.next \
  --exclude=auto-update.log --exclude=.auto-update.lock \
  --exclude=.auto-update-skip --exclude=.auto-update-skip-notice \
  "$SOURCE:$SOURCE_APP_DIR/" "$STAGE/app/"
if [ "$ENV_MODE" = "source" ] || [ ! -f "$APP_DIR/.env" ]; then
  rsync -a "$SOURCE:$SOURCE_APP_DIR/.env" "$STAGE/app/.env"
else
  cp "$APP_DIR/.env" "$STAGE/app/.env"
fi
chmod 600 "$STAGE/app/.env"

if command -v ss >/dev/null 2>&1; then
  if ss -ltn | awk '{print $4}' | grep -q ":${REHEARSE_PORT}$"; then
    die "port $REHEARSE_PORT is already in use; set REHEARSE_PORT to a free loopback port"
  fi
fi

log "starting isolated restore rehearsal in Compose project $REHEARSE_PROJECT"
(
  cd "$STAGE/app"
  APP_PORT_BIND="127.0.0.1:${REHEARSE_PORT}:3000" docker compose -p "$REHEARSE_PROJECT" up -d --build
)
(
  cd "$STAGE/app"
  docker compose -p "$REHEARSE_PROJECT" cp "$STAGE/$BACKUP_NAME" mbarete-app:/tmp/migration-restore
  docker compose -p "$REHEARSE_PROJECT" stop mbarete-app
  docker compose -p "$REHEARSE_PROJECT" run --rm -T mbarete-app npx tsx scripts/restore-backup.ts /tmp/migration-restore
  docker compose -p "$REHEARSE_PROJECT" start mbarete-app
)
wait_health "$REHEARSE_HEALTH_URL" || die "restored rehearsal failed its health check"
(
  cd "$STAGE/app"
  docker compose -p "$REHEARSE_PROJECT" stop
)
log "restore rehearsal passed: rows, files and application health are verified"

if [ "$CUTOVER" != "1" ]; then
  log "the live mainland app was not changed"
  log "inspect it, then rerun with CUTOVER=1 to restore $BACKUP_NAME into the live app"
  log "staging and rehearsal volumes were kept for inspection"
  exit 0
fi

log "creating a rollback backup of the live mainland app"
(
  cd "$APP_DIR"
  docker compose exec -T mbarete-app npx tsx scripts/backup-now.ts
)
if [ -z "$LOCAL_BACKUP_DIR" ]; then
  LOCAL_BACKUP_DIR="$(backup_volume_path || true)"
fi
[ -n "$LOCAL_BACKUP_DIR" ] || die "could not find the mainland rollback directory; set LOCAL_BACKUP_DIR"
ROLLBACK_NAME="$(latest_backup "$LOCAL_BACKUP_DIR" 2>/dev/null || true)"
[ -n "$ROLLBACK_NAME" ] || die "no usable mainland rollback backup found"
ROLLBACK_PATH="$LOCAL_BACKUP_DIR/$ROLLBACK_NAME"

rollback_live() {
  log "rolling back the mainland app to $ROLLBACK_NAME"
  git -C "$APP_DIR" reset --hard "$MAINLAND_COMMIT"
  (
    cd "$APP_DIR"
    docker compose stop mbarete-app
    docker compose build mbarete-app
    docker compose run --rm -T mbarete-app npx tsx scripts/restore-backup.ts "$CONTAINER_BACKUP_DIR/$ROLLBACK_NAME"
    docker compose up -d mbarete-app
  )
  wait_health "$LIVE_HEALTH_URL" || log "the rollback app did not become healthy; inspect it before retrying"
}

if [ "$MAINLAND_COMMIT" = "$SOURCE_COMMIT" ]; then
  log "mainland already runs Tokyo's commit; no live code rebuild is needed"
else
  log "stopping the live mainland app for its code update"
  (
    cd "$APP_DIR"
    docker compose stop mbarete-app
  )
  git -C "$APP_DIR" reset --hard "$SOURCE_COMMIT"
  if ! (
    cd "$APP_DIR"
    docker compose up -d --build
  ); then
    log "could not start the Tokyo code on the mainland; restoring the previous code"
    git -C "$APP_DIR" reset --hard "$MAINLAND_COMMIT"
    (
      cd "$APP_DIR"
      docker compose up -d --build
    )
    die "cutover aborted before any live data was restored"
  fi

  if ! wait_health "$LIVE_HEALTH_URL"; then
    log "the Tokyo code did not become healthy on the mainland; restoring the previous code"
    git -C "$APP_DIR" reset --hard "$MAINLAND_COMMIT"
    (
      cd "$APP_DIR"
      docker compose up -d --build
    )
    die "cutover aborted before any live data was restored"
  fi
fi
(
  cd "$APP_DIR"
  docker compose cp "$STAGE/$BACKUP_NAME" mbarete-app:/tmp/migration-restore
)
if ! (
  cd "$APP_DIR"
  docker compose stop mbarete-app
  docker compose run --rm -T mbarete-app npx tsx scripts/restore-backup.ts /tmp/migration-restore
); then
  if [ "$ROLLBACK" = "1" ]; then
    rollback_live || log "rollback failed; use $ROLLBACK_PATH for manual recovery"
  fi
  die "live restore failed"
fi
(
  cd "$APP_DIR"
  docker compose up -d mbarete-app
)
if ! wait_health "$LIVE_HEALTH_URL"; then
  if [ "$ROLLBACK" = "1" ]; then
    rollback_live || log "rollback failed; use $ROLLBACK_PATH for manual recovery"
  fi
  die "the restored mainland app failed its health check"
fi

if [ "$STOP_SOURCE_AFTER_CUTOVER" = "1" ]; then
  log "stopping Tokyo now that the mainland app is healthy"
  remote "cd '$SOURCE_APP_DIR' && docker compose stop mbarete-app"
fi

log "cutover complete and healthy"
log "sign in with the Tokyo credentials and check catalog photos, an order and its proforma"
log "rollback snapshot retained at $ROLLBACK_PATH"
