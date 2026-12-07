#!/usr/bin/env bash
# Is there a recent backup? Read-only: it changes and deletes nothing. Exit 0 = healthy, 1 = needs attention.
#
#   bash deploy/backup-check.sh                       newest database and uploads backups must be under 26 hours old
#   BACKUP_DIR=... MAX_AGE_HOURS=26 bash deploy/backup-check.sh
#
# It proves that a recent, non-empty file exists and that the last scheduled run did not fail - NOT that the file restores. Only a test restore
# (deploy/restore-db.sh without --replace) proves that.
set -u
BACKUP_DIR="${BACKUP_DIR:-/var/backups/compass-tools}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-26}"
case "$MAX_AGE_HOURS" in '' | *[!0-9]* | 0) echo "MAX_AGE_HOURS must be a whole number of hours" >&2; exit 2 ;; esac
problems=0
problem() { echo "PROBLEM: $*"; problems=$((problems + 1)); }

[ -d "$BACKUP_DIR" ] && [ -r "$BACKUP_DIR" ] || { echo "PROBLEM: cannot read $BACKUP_DIR (run as the backup user or root)"; exit 1; }

check_kind() { # check_kind <label> <glob> <glob>
  local label="$1" newest
  newest="$(find "$BACKUP_DIR" -maxdepth 1 -type f \( -name "$2" -o -name "$3" \) | sed 's|.*/||' | sort -r | head -n 1)"
  if [ -z "$newest" ]; then problem "no $label backup in $BACKUP_DIR"; return; fi
  local file="$BACKUP_DIR/$newest"
  [ -s "$file" ] || problem "the newest $label backup is empty: $newest"
  if [ -n "$(find "$file" -maxdepth 0 -mmin "+$((MAX_AGE_HOURS * 60))")" ]; then problem "the newest $label backup is older than $MAX_AGE_HOURS hours: $newest"; else echo "ok: newest $label backup $newest"; fi
}
check_kind database 'compass-*.dump' 'compass-*.dump.age'
check_kind uploads 'uploads-*.tar.gz' 'uploads-*.tar.gz.age'

if [ -f "$BACKUP_DIR/last-failure" ]; then
  failed="$(cat "$BACKUP_DIR/last-failure")"
  succeeded="$(cat "$BACKUP_DIR/last-success" 2>/dev/null || true)"
  [[ -z "$succeeded" || "$failed" > "$succeeded" ]] && problem "the last scheduled backup FAILED at $failed"
fi
echo "database backups kept: $(find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'compass-*.dump' -o -name 'compass-*.dump.age' \) | wc -l); protected with .keep: $(find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.keep' | wc -l)"
[ "$problems" -eq 0 ]
