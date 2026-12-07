#!/usr/bin/env bash
# Restore a backup made by backup-db.sh.
#
#   bash deploy/restore-db.sh /var/backups/compass-tools/compass-20261013T021500Z.dump            # TEST restore (default, harmless)
#   bash deploy/restore-db.sh /var/backups/compass-tools/compass-20261013T021500Z.dump --replace  # REPLACE the live database
#
# TEST restore (the default): restores into a throw-away database named compass_restore_check next to the live one, prints row
# counts for a few core tables so you can see the backup is real, then drops it. The live database and the running site are not
# touched. Do this routinely - a backup you have never restored is a hope, not a backup.
#
# Either mode first reads the whole file (an incomplete dump is refused) and checks that the database disk has room for a second copy.
#
# --replace: it needs you to type the database name to confirm. The live database is never dropped or overwritten:
#   1. the backup is restored into a NEW database while the website keeps running. If that fails for any reason, the new database is
#      removed and nothing else has happened;
#   2. only then is the website stopped and a fresh safety backup of the CURRENT database taken (skipped, and said so, when the database
#      is brand new and empty);
#   3. the two databases swap names in one transaction (both renames happen or neither does). The previous database is KEPT as
#      <name>_before_restore_<time> - with its retained security codes removed - until you remove it yourself;
#   4. the website is started again. If it does not become healthy, the commands that swap the previous database back are printed.
# Any failure or interruption before step 3 leaves the live database as it was and starts the website again. If the script is stopped, or loses its connection, once
# step 3 has taken effect, it says so, removes the retained security codes from the kept copy, starts the website and prints the way back. A restart of the machine
# cannot be handled by a script: services stopped here stay stopped after a reboot - start them with the command above, or run this script again.
# The restored database has NO retained security codes (backups exclude them by design). Encrypted (.age) backups must be decrypted
# first:  age -d -i key.txt file.age > file.dump
# shellcheck source=./common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

need_cmd docker
FILE="${1:-}"
MODE="${2:---verify}"
[ -n "$FILE" ] || die "Usage: bash deploy/restore-db.sh <backup .dump file> [--verify|--replace]"
[ -f "$FILE" ] || die "Backup file not found: $FILE"
case "$FILE" in *.age) die "That backup is age-encrypted. Decrypt it first (age -d -i <your key file> '$FILE' > restored.dump) and pass the .dump." ;; esac
case "$MODE" in --verify|--replace) ;; *) die "Unknown option '$MODE' (use --verify or --replace)." ;; esac

check_env_file
[ -n "$(dc ps -q db)" ] || die "The db container is not running (docker compose up -d db)."
db_exec pg_restore --list < "$FILE" >/dev/null || die "That file is not a readable PostgreSQL custom-format dump."
# Before anything is created: a dump cut short passes the check above and would only fail halfway through the restore.
dump_is_complete "$FILE" || die "That dump is incomplete or damaged (it cannot be read to the end). Nothing was changed. Use another backup."

LIVE_DB="$(app_db_name)"
[ -n "$LIVE_DB" ] || die "Could not determine the database name."
case "$LIVE_DB" in *[!A-Za-z0-9_]*) die "The database name contains characters this script does not handle (letters, digits and _ only). Nothing was changed." ;; esac

restore_into() { # $1 = target database (must already exist)
  db_exec sh -c 'pg_restore -U "$POSTGRES_USER" -d "$1" --no-owner --exit-on-error' sh "$1" < "$FILE"
}
drop_database() { psql_in postgres "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)" >/dev/null; }
has_table() { [ "$(psql_in "$1" "SELECT to_regclass('public.\"$2\"') IS NOT NULL")" = "t" ]; }

# A restored copy must be a whole CRM database before it may be used: the core tables and the migration history. The summary lets you compare it with what you
# expect. A migration recorded as unfinished is reported, not refused: restoring that very state may be what a recovery needs.
check_restored_database() { # $1 = database
  local table unfinished
  for table in Account Company Contact Lead Quote Booking _prisma_migrations; do
    has_table "$1" "$table" || die "That backup is not a complete CRM database (no $table table), so it will not be used."
  done
  printf '  restored structure: %s\n' "$(psql_in "$1" "SELECT (SELECT count(*) FROM pg_tables WHERE schemaname='public') || ' tables, ' || (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relnamespace='public'::regnamespace) || ' indexes (' || (SELECT count(*) FROM pg_index WHERE NOT indisvalid) || ' invalid), ' || (SELECT count(*) FROM pg_constraint WHERE connamespace='public'::regnamespace) || ' constraints, ' || (SELECT count(*) FROM pg_sequences WHERE schemaname='public') || ' sequences, ' || (SELECT count(*) FROM \"_prisma_migrations\" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) || ' applied migrations, latest ' || COALESCE((SELECT max(migration_name) FROM \"_prisma_migrations\" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL), 'none')")"
  unfinished="$(psql_in "$1" 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL')"
  [ "$unfinished" = "0" ] || yellow "The restored copy records $unfinished unfinished migration(s): check them before the website is updated on it."
}

# A restore builds a second copy next to the live one. Running the disk full would stop the live database too, so look first.
require_disk_space() {
  [ "${RESTORE_SKIP_SPACE_CHECK:-0}" = "1" ] && return 0
  local live_kb dump_kb need_kb free_kb
  live_kb="$(psql_in postgres "SELECT pg_database_size('$LIVE_DB') / 1024" 2>/dev/null || true)"
  case "$live_kb" in ''|*[!0-9]*) live_kb=0 ;; esac
  dump_kb=$(($(wc -c < "$FILE") / 1024))
  need_kb=$((dump_kb * 5))
  [ "$live_kb" -gt "$need_kb" ] && need_kb="$live_kb"
  need_kb=$((need_kb + 262144))
  free_kb="$(db_exec sh -c 'df -Pk "${PGDATA:-/var/lib/postgresql/data}" | awk "NR==2 {print \$4}"' </dev/null 2>/dev/null || true)"
  case "$free_kb" in
    ''|*[!0-9]*) yellow "Could not read the free space of the database disk; continuing without that check." ;;
    *) [ "$free_kb" -ge "$need_kb" ] || die "Not enough free space on the database disk for a second copy: about $((need_kb / 1024)) MB needed, $((free_kb / 1024)) MB free. Nothing was changed. Free some space (docker system df), or set RESTORE_SKIP_SPACE_CHECK=1 if you know the estimate is wrong." ;;
  esac
}

if [ "$MODE" = "--verify" ]; then
  require_disk_space
  step "Test restore into a temporary database (the live database is untouched)"
  scratch="compass_restore_check"
  [ "$scratch" != "$LIVE_DB" ] || die "The live database uses the name reserved for test restores."
  # Never remove a database this run did not create: one that already carries this name may be left from an interrupted test restore, or be somebody's.
  exists="$(psql_in postgres "SELECT count(*) FROM pg_database WHERE datname = '$scratch'")" || die "Could not check for an earlier test database. Nothing was changed."
  [ "$exists" = "0" ] || die "A database called $scratch already exists and was not touched. Look at it, remove it yourself if it is a leftover, then run the test restore again."
  psql_in postgres "CREATE DATABASE $scratch" >/dev/null
  trap 'drop_database "$scratch" 2>/dev/null || true' EXIT
  restore_into "$scratch"
  green "Restore completed. Row counts in the restored copy:"
  for table in Account Contact Lead Quote Booking Task; do
    printf '  %-10s %s\n' "$table" "$(psql_in "$scratch" "SELECT count(*) FROM \"$table\"" 2>/dev/null || echo 'n/a')"
  done
  printf '  %-10s %s\n' "migrations" "$(psql_in "$scratch" 'SELECT count(*) FROM "_prisma_migrations"' 2>/dev/null || echo 'n/a')"
  check_restored_database "$scratch"
  green "Test restore OK; temporary database removed."
  exit 0
fi

# ---- --replace ----------------------------------------------------------------------------------------------------------------
yellow "This will REPLACE the live database '$LIVE_DB' with the contents of: $FILE"
yellow "The backup is loaded into a separate database first; the website goes offline only for the switch. Data created since the backup was taken will no longer be in the live database."
printf 'Type the database name (%s) to continue: ' "$LIVE_DB"
read -r typed
[ "$typed" = "$LIVE_DB" ] || die "Confirmation did not match. Nothing was changed."

# The installed version must be read BEFORE the app is stopped (and the restart below must use the same one).
require_app_version
require_disk_space

stamp="$(date -u +%Y%m%d%H%M%S)"
STAGING="${LIVE_DB}_restoring_$stamp"
KEPT="${LIVE_DB}_before_restore_$stamp"
[ "${#KEPT}" -le 63 ] || die "The database name is too long for this script. Nothing was changed."
# RESTORE_RESTART_SERVICES lets the CI rehearsal leave the tunnel out (it has no real token there); a real recovery keeps the default.
RESTART_SERVICES="${RESTORE_RESTART_SERVICES:-app cvv-cleanup cloudflared}"

leftovers="$(psql_in postgres "SELECT datname || ' (' || pg_size_pretty(pg_database_size(datname)) || ')' FROM pg_database WHERE datname LIKE '${LIVE_DB}\\_before\\_restore\\_%' OR datname LIKE '${LIVE_DB}\\_restoring\\_%' ORDER BY 1" || true)"
if [ -n "$leftovers" ]; then
  yellow "Databases left by earlier restores (each holds customer data and uses disk space; remove the ones you no longer need):"
  yellow "$leftovers"
fi

staging_exists=0
site_stopped=0
switch_attempted=0
swapped=0
live_has_data=0

undo_commands() {
  yellow "To go back to the previous database:"
  printf '  bash deploy/compose.sh stop cloudflared cvv-cleanup app\n'
  printf "  echo 'ALTER DATABASE \"%s\" RENAME TO \"%s_rejected_%s\"; ALTER DATABASE \"%s\" RENAME TO \"%s\";' | bash deploy/compose.sh exec -T db sh -c 'psql -U \"\$POSTGRES_USER\" -d postgres -v ON_ERROR_STOP=1 -1 -f -'\n" "$LIVE_DB" "$LIVE_DB" "$stamp" "$KEPT" "$LIVE_DB"
  printf '  bash deploy/compose.sh up -d %s\n' "$RESTART_SERVICES"
}

# After the switch. Retained security codes are destroyed 24 hours after signing and the cleanup job only visits the live database, so a kept copy must not hold them.
tidy_previous_database() {
  if [ "$live_has_data" = "1" ]; then
    psql_in "$KEPT" "DO \$x\$ BEGIN IF to_regclass('public.\"PaymentMethodCvv\"') IS NOT NULL THEN TRUNCATE \"PaymentMethodCvv\"; END IF; END \$x\$" >/dev/null \
      || red "COULD NOT REMOVE the retained security codes from '$KEPT'. Drop that database now (command below)."
  else
    drop_database "$KEPT" || yellow "Could not remove the empty database '$KEPT'."
  fi
}

# 0 = the previous database now carries the kept name (the switch took effect), 1 = it does not, 2 = the server could not be asked.
switch_happened() {
  local found
  found="$(psql_in postgres "SELECT count(*) FROM pg_database WHERE datname = '$KEPT'" 2>/dev/null)" || return 2
  [ "$found" = "1" ]
}

start_site() {
  yellow "Starting the website again."
  # shellcheck disable=SC2086
  dc up -d $RESTART_SERVICES || red "The website could not be restarted. Start it with: bash deploy/compose.sh up -d $RESTART_SERVICES"
}

finish_after_switch() {
  red "The databases WERE switched before this script stopped: '$LIVE_DB' is now the restored database."
  tidy_previous_database
  start_site
  if [ "$live_has_data" = "1" ]; then
    green "The previous database is kept as '$KEPT'."
    undo_commands
  fi
}

# Whatever ends the script before it has finished - an error, Ctrl-C, a dropped SSH session - lands here. Nothing in it may stop it half way (writing to a closed
# terminal fails), and a second signal is ignored.
cleanup_on_exit() {
  local status=$? happened=1
  set +e
  trap - EXIT
  trap '' INT TERM HUP PIPE
  [ "$swapped" = "1" ] && happened=0
  if [ "$swapped" = "0" ] && [ "$switch_attempted" = "1" ]; then
    switch_happened
    happened=$?
  fi
  case "$happened" in
    0) finish_after_switch ;;
    *)
      if [ "$happened" = "2" ]; then
        red "Could not check whether the databases were switched. List them with: bash deploy/compose.sh exec -T db sh -c 'psql -U \"\$POSTGRES_USER\" -d postgres -l'"
        red "If '$KEPT' exists, the restore took effect: empty its table PaymentMethodCvv, or drop that database."
      else
        if [ "$staging_exists" = "1" ]; then
          drop_database "$STAGING" || yellow "Could not remove the temporary database '$STAGING'; remove it later."
        fi
        yellow "The live database '$LIVE_DB' was not changed."
      fi
      [ "$site_stopped" = "1" ] && start_site
      ;;
  esac
  [ "$status" = "0" ] && status=1
  exit "$status"
}
trap cleanup_on_exit EXIT
trap 'exit 130' INT TERM HUP

step "Loading the backup into a new database (the live database and the website are not touched)"
staging_exists=1
psql_in postgres "CREATE DATABASE \"$STAGING\"" >/dev/null
restore_into "$STAGING" || die "THE RESTORE FAILED while loading the backup. Fix the cause shown above (often disk space) or use another backup."
has_table "$STAGING" Account || die "That backup does not contain the CRM's tables (no Account table), so it will not replace the live database."
check_restored_database "$STAGING"

step "Stopping the website (the database stays up)"
site_stopped=1
dc stop cloudflared cvv-cleanup app

# A safety backup file of what is there now - but only when there IS something: a brand-new database (a replacement server that has never run the CRM) has no
# tables, and backup-db.sh deliberately refuses to keep a dump without the Account table, which would abort this restore on exactly the machine it exists for.
state="$(database_state)" || die "Could not tell whether the current database holds data, so the databases were not switched."
if [ "$state" = "existing" ]; then
  live_has_data=1
  step "Safety backup of the CURRENT database"
  # Without pruning: the file being restored may itself be an old backup in the same folder.
  BACKUP_SKIP_PRUNE=1 bash "$ROOT_DIR/deploy/backup-db.sh" || die "The safety backup failed, so the databases were not switched."
else
  yellow "The current database has no CRM tables (a fresh install), so there is nothing to back up first."
fi

step "Switching to the restored database"
switch_databases() {
  local attempt
  for attempt in 1 2 3; do
    psql_in postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$LIVE_DB', '$STAGING') AND pid <> pg_backend_pid()" >/dev/null || return 1
    # Both renames travel in ONE command string, which PostgreSQL runs as one transaction: either both happen or neither does.
    if psql_in postgres "ALTER DATABASE \"$LIVE_DB\" RENAME TO \"$KEPT\"; ALTER DATABASE \"$STAGING\" RENAME TO \"$LIVE_DB\";" >/dev/null; then return 0; fi
    [ "$attempt" = "3" ] || sleep 2
  done
  return 1
}
switch_attempted=1
switch_databases || die "The databases could not be switched (is another program connected to '$LIVE_DB'?)."
swapped=1
green "Restore completed: '$LIVE_DB' is now the restored database."

tidy_previous_database

step "Starting the website"
started=1
# shellcheck disable=SC2086
dc up -d $RESTART_SERVICES || started=0
# The services have been started (or the failure is reported below): the exit handler has nothing left to do.
trap - EXIT INT TERM HUP
if [ "$started" = "0" ] || ! (wait_healthy app "${RESTORE_HEALTH_TIMEOUT:-240}"); then
  red "The restore is in place, but the website did not come up healthy on it."
  [ "$live_has_data" = "1" ] && undo_commands
  exit 1
fi
bash "$ROOT_DIR/deploy/verify.sh" || yellow "verify.sh reported problems - read them above."

if [ "$live_has_data" = "1" ]; then
  printf '\n'
  green "The previous database is kept as '$KEPT'."
  undo_commands
  yellow "Once you have checked the website, remove the previous database (it holds customer data and uses disk space):"
  printf "  bash deploy/compose.sh exec -T db sh -c 'dropdb -U \"\$POSTGRES_USER\" %s'\n" "$KEPT"
fi
