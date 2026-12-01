#!/usr/bin/env bash
#
# Nightly backup of the Strapi CMS on the VPS: database dump + snapshot of the media library.
#
#   scripts/backup.sh                 # run as the Strapi user (hvtdp-cms), e.g. from cron
#
# - Database: mysqldump of DATABASE_NAME (credentials from <strapi>/.env, never on the command line)
#   → <backups>/db/strapi_<YYYY-MM-DD_HHMM>.sql.gz
# - Media: rsync snapshot of public/uploads → <backups>/uploads/<YYYY-MM-DD>/. Unchanged files are hard links
#   to the previous snapshot, so each extra day only costs the new/changed files.
# - Keeps KEEP_DAYS days (default 14) of both; other files in <backups> are left alone.
#
# Environment: STRAPI_DIR (default ~/strapi), BACKUP_DIR (default ~/backups), KEEP_DAYS (default 14).
# Restore: see DEPLOY-VPS.md, section 6.

set -euo pipefail

STRAPI_DIR="${STRAPI_DIR:-$HOME/strapi}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
fail() {
  log "ERROR: $*" >&2
  exit 1
}

# One run at a time (a slow run must not overlap with the next one).
[[ -d "$BACKUP_DIR" && -w "$BACKUP_DIR" ]] || fail "backup dir $BACKUP_DIR missing or not writable"
exec 9>"$BACKUP_DIR/.backup.lock"
flock -n 9 || fail "another backup is still running"

command -v mysqldump >/dev/null || fail "mysqldump is required"
command -v rsync >/dev/null || fail "rsync is required"
[[ -f "$STRAPI_DIR/.env" ]] || fail "$STRAPI_DIR/.env not found"

# Reads KEY from .env without sourcing it (values may contain characters the shell would interpret).
env_value() {
  local line
  line="$(grep -E "^$1=" "$STRAPI_DIR/.env" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\"}"
  line="${line#\"}"
  line="${line%\'}"
  line="${line#\'}"
  printf '%s' "$line"
}

mkdir -p "$BACKUP_DIR/db" "$BACKUP_DIR/uploads"

# --- Database -----------------------------------------------------------------------------------
DB_NAME="$(env_value DATABASE_NAME)"
[[ -n "$DB_NAME" ]] || fail "DATABASE_NAME missing in .env"

# Credentials go into a private option file, so they don't show up in `ps`.
CNF="$(mktemp)"
trap 'rm -f "$CNF"' EXIT
chmod 600 "$CNF"
{
  echo '[client]'
  for pair in host:DATABASE_HOST port:DATABASE_PORT user:DATABASE_USERNAME; do
    value="$(env_value "${pair#*:}")"
    [[ -n "$value" ]] && echo "${pair%%:*}=$value"
  done
  echo "password=\"$(env_value DATABASE_PASSWORD)\""
} >"$CNF"

DUMP="$BACKUP_DIR/db/strapi_$(date +%F_%H%M).sql.gz"
log "Dumping database $DB_NAME"
mysqldump --defaults-extra-file="$CNF" --single-transaction --no-tablespaces --routines "$DB_NAME" |
  gzip >"$DUMP.part"
# A dump that ends without the completion marker is broken (e.g. lost connection).
gzip -dc "$DUMP.part" | tail -n 1 | grep -q 'Dump completed' || fail "dump incomplete, kept as $DUMP.part"
mv "$DUMP.part" "$DUMP"
log "  $(du -h "$DUMP" | cut -f1) $DUMP"

# --- Media library ------------------------------------------------------------------------------
TODAY="$BACKUP_DIR/uploads/$(date +%F)"
PREVIOUS="$(find "$BACKUP_DIR/uploads" -mindepth 1 -maxdepth 1 -type d ! -path "$TODAY" | sort | tail -n 1)"
log "Snapshot of uploads → $TODAY"
rsync -a --delete ${PREVIOUS:+--link-dest="$PREVIOUS"} "$STRAPI_DIR/public/uploads/" "$TODAY/"
log "  $(find "$TODAY" -type f | wc -l) files"

# --- Retention ----------------------------------------------------------------------------------
# By the date in the name: rsync copies the directory mtime of the source, so mtime says nothing here.
CUTOFF="$(date -d "-$KEEP_DAYS days" +%F)"
for entry in "$BACKUP_DIR"/db/strapi_*.sql.gz* "$BACKUP_DIR"/uploads/*/; do
  [[ -e "$entry" ]] || continue
  day="$(basename "$entry")"
  day="${day#strapi_}"
  day="${day:0:10}"
  if [[ "$day" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && "$day" < "$CUTOFF" ]]; then
    rm -rf "$entry"
    log "  removed $entry"
  fi
done

log "Backup done ($(du -sh "$BACKUP_DIR" | cut -f1) in $BACKUP_DIR)"
