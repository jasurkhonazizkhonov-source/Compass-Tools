#!/usr/bin/env bash
# Logical backup of the Compass Tools PostgreSQL database (pg_dump custom format) to the VPS.
#
#   bash deploy/backup-db.sh
#   BACKUP_DIR=/var/backups/compass-tools KEEP_DAYS=14 bash deploy/backup-db.sh
#
# What it does
#   * dumps the application database from the running `db` container (no database port is ever published);
#   * EXCLUDES the data of the "PaymentMethodCvv" table. Retained security codes (CVV/CVC) are destroyed 24 hours after the signed
#     booking form; a backup that kept them would keep them for as long as the backup lives. Everything else - including the
#     ENCRYPTED card numbers - is in the backup, so a backup is as sensitive as the database: see "Backups" in
#     docs/DEPLOYMENT_OVHCLOUD_CLOUDFLARE.md (permissions, off-box copies must be encrypted, the keys are NOT in the backup);
#   * writes the file with mode 600 in a 700 directory, verifies it can be read back from first byte to last and that the CVV data
#     really is absent, then deletes backups older than KEEP_DAYS (default 14) among the files named compass-*.dump[.age] in that folder - but
#     never one of the newest BACKUP_KEEP_MIN (default 7), and never one with a "<file>.keep" marker beside it (deploy/backup-retention.sh);
#   * optional encryption: if BACKUP_AGE_RECIPIENT is set (an `age` public key) the dump is encrypted with age and the plaintext
#     file removed. If it is set but `age` is not installed the script FAILS rather than leave an unencrypted copy.
#
# It prints file names and sizes only - never data or credentials.
# shellcheck source=./common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
# shellcheck source=./backup-retention.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-retention.sh"

need_cmd docker
BACKUP_DIR="${BACKUP_DIR:-/var/backups/compass-tools}"
KEEP_DAYS="${KEEP_DAYS:-14}"
case "$KEEP_DAYS" in ''|*[!0-9]*|0) die "KEEP_DAYS must be a whole number of days, at least 1." ;; esac

check_env_file
[ -n "$(dc ps -q db)" ] || die "The db container is not running (docker compose up -d db)."

if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
  command -v age >/dev/null 2>&1 || die "BACKUP_AGE_RECIPIENT is set but 'age' is not installed (sudo apt-get install age). Refusing to write an unencrypted backup."
fi

umask 077
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Free space first (as backup-uploads.sh does): the dump is compressed, so the database's own size is a safe upper bound for the file. A full disk would otherwise be found out only when the
# dump runs dry, and a backup disk that fills up also stops the next day's backup. Nothing existing is touched when this refuses.
step "Checking the free space"
db_bytes="$(psql_in "$(app_db_name)" 'SELECT pg_database_size(current_database())' 2>/dev/null || true)"
case "$db_bytes" in
  '' | *[!0-9]*) yellow "Could not measure the database size, so the free-space check was skipped." ;;
  *)
    avail="$(df -P -B1 "$BACKUP_DIR" | awk 'NR==2 {print $4}')"
    echo "database: $(( db_bytes / 1048576 )) MB   free in $BACKUP_DIR: $(( avail / 1048576 )) MB"
    [ "$avail" -ge "$db_bytes" ] || die "Not enough free space in $BACKUP_DIR for this backup. Free some space or back up to a bigger disk (BACKUP_DIR=...). No existing backup was touched."
    ;;
esac

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
final="$BACKUP_DIR/compass-$stamp.dump"
partial="$final.partial"
trap 'rm -f "$partial"' EXIT

step "Dumping the database (CVV data excluded)"
db_exec sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6 --no-owner --exclude-table-data="\"PaymentMethodCvv\""' > "$partial"

[ -s "$partial" ] || die "The dump is empty."
listing="$(db_exec pg_restore --list < "$partial")" || die "The dump cannot be read back (pg_restore --list failed); not keeping it."
grep -Eq ' TABLE public "?Account"? ' <<<"$listing" || die "The dump does not contain the Account table; not keeping it."
if grep -Eq ' TABLE DATA public "?PaymentMethodCvv"? ' <<<"$listing"; then
  die "The dump contains PaymentMethodCvv data. Refusing to keep it: retained security codes must not be backed up."
fi
dump_is_complete "$partial" || die "The dump is incomplete or damaged (it cannot be read to the end); not keeping it. Check the free disk space and try again."

mv "$partial" "$final"
trap - EXIT
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
  # If encryption fails, neither the unencrypted copy nor a half-written .age file may be left behind (the run then fails and is reported).
  trap 'rm -f "$final" "$final.age"' EXIT
  age -r "$BACKUP_AGE_RECIPIENT" -o "$final.age" "$final"
  # The file really is an age file (its first 21 bytes are age's own header: no key is needed to see that) before the plaintext is removed. Reading it back needs the PRIVATE key, which is not on this server.
  [ -s "$final.age" ] && [ "$(head -c 21 "$final.age")" = "age-encryption.org/v1" ] || die "The encrypted file is missing or is not an age file; the run failed and no backup was kept. Check the BACKUP_AGE_RECIPIENT value."
  rm -f "$final"
  trap - EXIT
  final="$final.age"
fi
chmod 600 "$final"
green "Backup written: $final ($(du -h "$final" | cut -f1))"

# restore-db.sh takes its safety backup with BACKUP_SKIP_PRUNE=1: the file being restored may be one of the old ones.
if [ "${BACKUP_SKIP_PRUNE:-0}" = "1" ]; then
  step "Keeping every existing backup (pruning skipped)"
else
  step "Pruning backups older than $KEEP_DAYS days (keeping at least the newest ${BACKUP_KEEP_MIN:-7} and any marked .keep)"
  prune_backups "$BACKUP_DIR" "$KEEP_DAYS" 'compass-*.dump' 'compass-*.dump.age' || yellow "Old backups could not be pruned; the new backup is safe."
fi
echo "Remaining backups: $(find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'compass-*.dump' -o -name 'compass-*.dump.age' \) | wc -l)"
if [ -z "${BACKUP_AGE_RECIPIENT:-}" ]; then
  yellow "WARNING: this backup is NOT encrypted (BACKUP_AGE_RECIPIENT is not set). Anyone who can read $BACKUP_DIR can read every customer record in it. Set BACKUP_AGE_RECIPIENT to an age public key (and keep the private key off this server) to encrypt backups."
fi
yellow "Reminder: this file holds encrypted card numbers and personal data. Copy it OFF this server only in encrypted form, and keep the card/IP/Gmail encryption keys somewhere else - without them the backup cannot be used."
