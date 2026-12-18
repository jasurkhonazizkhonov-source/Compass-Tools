#!/usr/bin/env bash
# REHEARSAL of deploy/restore-db.sh (and deploy/backup-db.sh) WITHOUT Docker, against a REAL PostgreSQL.
#
#   PG_BIN=/path/to/postgresql-17/bin PGHOST=127.0.0.1 PGPORT=54329 PGPASSWORD=... PGUSER=postgres PGSSLMODE=require \
#     bash deploy/rehearsal/restore-rehearsal.sh /path/to/a-real-backup.dump
#
# WHAT THIS IS: the real scripts (copied unchanged into a temp directory) run with a tiny stand-in for `docker` (deploy/rehearsal/docker) that turns
# `docker compose exec -T db <cmd>` into <cmd> run locally against the PostgreSQL named by PG*; `compose stop/up` are only logged. So it exercises the SCRIPT LOGIC for real - the
# confirmation prompt, the safety-backup decision (skipped for a brand-new empty database, taken for one with data), the load-then-switch restore and every way it can stop, the row counts -
# against a real PostgreSQL. WHAT IT IS NOT: a Docker run. It proves nothing about the image, Compose, the container's postgres user, networking or cloudflared; verify.sh is replaced
# by a stub; run `bash deploy/ci-smoke.sh` (real Docker) for those. Everything it creates is a throw-away database whose name starts with `rehearsal_` (and the test-restore
# database compass_restore_check). It removes those at the end, so it REFUSES to start when any of them already exists, and on a server that is not on this computer.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
DUMP="${1:?usage: restore-rehearsal.sh <a real .dump file made by backup-db.sh or the Admin Database Backup page>}"
[ -f "$DUMP" ] || { echo "no such file: $DUMP" >&2; exit 2; }
: "${PG_BIN:?set PG_BIN to the directory holding psql, pg_dump, pg_restore (PostgreSQL 17)}"
: "${PGHOST:?}" "${PGPORT:?}" "${PGUSER:?}" "${PGPASSWORD:?}"
export PGHOST PGPORT PGUSER PGPASSWORD
export PATH="$PG_BIN:$PATH"
psql_admin() { psql -X -q -At -d postgres -v ON_ERROR_STOP=1 "$@"; }
# Fail closed before anything is created or any clean-up is registered: this script creates, replaces and DROPS databases by name.
case "$PGHOST" in
  127.0.0.1 | localhost | ::1) ;;
  *) [ "${REHEARSAL_ALLOW_REMOTE:-0}" = "1" ] || { echo "refusing: PGHOST is not this computer. Use a disposable local PostgreSQL (nothing was touched)." >&2; exit 2; } ;;
esac
existing="$(psql_admin -c "SELECT string_agg(datname, ', ') FROM pg_database WHERE datname LIKE 'rehearsal\\_%' OR datname = 'compass_restore_check'" | tr -d '\r')" || { echo "refusing: could not list the databases on that server (nothing was touched)." >&2; exit 2; }
[ -z "$existing" ] || { echo "refusing: databases with the rehearsal's own names already exist ($existing). Remove them yourself if they are leftovers of an earlier rehearsal, or use another server. Nothing was touched." >&2; exit 2; }

TMP="$(mktemp -d)"
cleanup() {
  # the databases first: psql may resolve to the stand-in in $TMP/bin, so removing that folder first left every rehearsal database behind
  for d in $(psql_admin -c "SELECT datname FROM pg_database WHERE datname LIKE 'rehearsal\\_%' OR datname = 'compass_restore_check'" 2>/dev/null | tr -d '\r'); do
    psql_admin -c "DROP DATABASE IF EXISTS $d WITH (FORCE)" >/dev/null 2>&1 || true
  done
  rm -rf "$TMP"
}
trap cleanup EXIT
mkdir -p "$TMP/deploy" "$TMP/bin" "$TMP/backups"
cp "$REPO"/deploy/*.sh "$TMP/deploy/"
cp "$HERE/docker" "$TMP/bin/docker" && chmod +x "$TMP/bin/docker"
# verify.sh needs a running stack; the rehearsal stands in a stub that records it was called.
printf '#!/usr/bin/env bash\necho "[stub] verify.sh called"\n' > "$TMP/deploy/verify.sh"
# restore-db.sh refuses an .env that other users could read; on a file system without Unix modes (Windows) `stat` cannot say 600, so the stand-in answers for it.
printf '#!/usr/bin/env bash\nif [ "${*: -1}" = ".env" ]; then echo 600; else exec "$REAL_STAT" "$@"; fi\n' > "$TMP/bin/stat" && chmod +x "$TMP/bin/stat"
export REAL_STAT="$(command -v stat)"
export REAL_PSQL="$(command -v psql)" REAL_PG_DUMP="$(command -v pg_dump)" REAL_DF="$(command -v df)"
cat > "$TMP/bin/psql" <<'STUB'
#!/usr/bin/env bash
if [ "${FAIL_SWITCH:-0}" = "1" ] && [[ "$*" == *"RENAME TO"* ]]; then echo "stand-in: the rename was refused" >&2; exit 1; fi
if [ "${FAIL_STATE:-0}" = "1" ] && [[ "$*" == *"information_schema.tables"* ]]; then echo "stand-in: connection lost" >&2; exit 2; fi
if [ "${SLOW_CREATE:-0}" = "1" ] && [[ "$*" == *"CREATE DATABASE"* ]]; then "$REAL_PSQL" "$@"; sleep 6; exit 0; fi
# The server commits the switch, then the connection is lost before the script hears about it.
if [ "${FAIL_AFTER_SWITCH:-0}" = "1" ] && [[ "$*" == *"RENAME TO"* ]]; then "$REAL_PSQL" "$@" || true; echo "stand-in: connection lost after the command" >&2; exit 2; fi
if [ "${SLOW_TRUNCATE:-0}" = "1" ] && [[ "$*" == *'TRUNCATE "PaymentMethodCvv"'* ]]; then sleep 6; fi
exec "$REAL_PSQL" "$@"
STUB
cat > "$TMP/bin/pg_dump" <<'STUB'
#!/usr/bin/env bash
if [ "${FAIL_DUMP:-0}" = "1" ]; then echo "stand-in: pg_dump failed" >&2; exit 1; fi
if [ "${SLOW_DUMP:-0}" = "1" ]; then sleep 8; fi
exec "$REAL_PG_DUMP" "$@"
STUB
cat > "$TMP/bin/df" <<'STUB'
#!/usr/bin/env bash
if [ "${LOW_DISK:-0}" = "1" ]; then printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nstub 1000 990 10 99%% /\n'; exit 0; fi
exec "$REAL_DF" "$@"
STUB
cat > "$TMP/bin/age" <<'STUB'
#!/usr/bin/env bash
# Stand-in for the age encryption tool: writes part of the output and fails when asked to. A successful run writes age's real 21-byte header ("age-encryption.org/v1") in front of the
# unchanged input, so backup-db.sh's check that the output really is an age file is exercised for real (it is NOT encrypted: the key is not available here).
while [ "$1" != "-o" ]; do shift; done
if [ "${FAIL_AGE:-0}" = "1" ]; then printf 'half' > "$2"; echo "stand-in: age failed" >&2; exit 1; fi
{ printf 'age-encryption.org/v1'; cat "$3"; } > "$2"
STUB
chmod +x "$TMP/bin/psql" "$TMP/bin/pg_dump" "$TMP/bin/df" "$TMP/bin/age"
export PGDATA="$TMP"
printf 'POSTGRES_USER=%s\n' "$PGUSER" > "$TMP/.env"
export PATH="$TMP/bin:$PATH" SHIM_LOG="$TMP/shim.log" APP_VERSION=rehearsal BACKUP_DIR="$TMP/backups" RESTORE_RESTART_SERVICES="app"
export POSTGRES_USER="$PGUSER"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf '  PASS  %s\n' "$*"; }
bad() { fail=$((fail + 1)); printf '  FAIL  %s\n' "$*"; }
expect() { # $1 = description, $2 = grep pattern, $3 = text
  if grep -Eq -- "$2" <<<"$3"; then ok "$1"; else bad "$1 (wanted /$2/)"; printf '%s\n' "$3" | tail -15 | sed 's/^/        | /'; fi
}
count() { psql -X -q -At -d "$1" -c "SELECT count(*) FROM \"$2\"" 2>/dev/null || echo n/a; }
run() { (cd "$TMP" && "$@") 2>&1 || true; } # the scripts exit non-zero on a refusal: the output is what is asserted

echo "== Source: the dump under test"
psql_admin -c "DROP DATABASE IF EXISTS rehearsal_source" -c "CREATE DATABASE rehearsal_source" >/dev/null
pg_restore --exit-on-error --no-owner -d rehearsal_source "$DUMP"
SRC_ACCOUNTS="$(count rehearsal_source Account)"
SRC_MIGRATIONS="$(count rehearsal_source _prisma_migrations)"
echo "   source: $SRC_ACCOUNTS accounts, $SRC_MIGRATIONS migrations"
[ "$SRC_ACCOUNTS" != "n/a" ] && [ "$SRC_ACCOUNTS" -gt 0 ] || { echo "the dump has no accounts: not a CRM backup" >&2; exit 2; }

echo "== 1. --verify (default): restores into a temporary database, shows counts, drops it, leaves the live database alone"
psql_admin -c "DROP DATABASE IF EXISTS rehearsal_data" -c "CREATE DATABASE rehearsal_data" >/dev/null
export POSTGRES_DB=rehearsal_data
out="$(run bash deploy/restore-db.sh "$DUMP")"
expect "prints the restored Account count" "Account +$SRC_ACCOUNTS" "$out"
expect "reports the migration count" "migrations +$SRC_MIGRATIONS" "$out"
expect "summarises the restored structure" "restored structure: [0-9]+ tables, [0-9]+ indexes \(0 invalid\), [0-9]+ constraints, [0-9]+ sequences, [0-9]+ applied migrations" "$out"
expect "says the test restore is OK" "Test restore OK" "$out"
[ "$(psql_admin -c "SELECT count(*) FROM pg_database WHERE datname='compass_restore_check'")" = "0" ] && ok "the temporary database was removed" || bad "the temporary database is still there"
[ "$(count rehearsal_data Account)" = "n/a" ] && ok "the live database was not touched (still empty)" || bad "the live database changed"

echo "== 1b. --verify NEVER removes a database that already carries the test name (R-16)"
psql_admin -c "CREATE DATABASE compass_restore_check" >/dev/null
psql -X -q -At -d compass_restore_check -c 'CREATE TABLE keep_me (id int); INSERT INTO keep_me VALUES (42)' >/dev/null
out="$(run bash deploy/restore-db.sh "$DUMP")"
expect "refuses and says nothing was touched" "already exists and was not touched" "$out"
[ "$(psql -X -q -At -d compass_restore_check -c 'SELECT id FROM keep_me' 2>/dev/null)" = "42" ] && ok "the existing database and its data are intact" || bad "the existing database was changed or removed"
psql_admin -c "DROP DATABASE IF EXISTS compass_restore_check WITH (FORCE)" >/dev/null

echo "== 2. --replace with a WRONG confirmation changes nothing"
out="$(printf 'not-the-name\n' | run bash deploy/restore-db.sh "$DUMP" --replace)"
expect "refuses" "Confirmation did not match. Nothing was changed" "$out"
[ "$(count rehearsal_data Account)" = "n/a" ] && ok "the database is untouched" || bad "the database changed"
grep -q "compose stop" "$SHIM_LOG" 2>/dev/null && bad "the application was stopped although the confirmation failed" || ok "the application was not stopped"

echo "== 3. --replace on a BRAND-NEW EMPTY database (a replacement server): no safety backup is attempted, and the restore completes"
psql_admin -c "DROP DATABASE IF EXISTS rehearsal_empty" -c "CREATE DATABASE rehearsal_empty" >/dev/null
export POSTGRES_DB=rehearsal_empty
: > "$SHIM_LOG"
out="$(printf 'rehearsal_empty\n' | run bash deploy/restore-db.sh "$DUMP" --replace)"
expect "says there is nothing to back up first" "no CRM tables .* nothing to back up first" "$out"
expect "completes the restore" "Restore completed" "$out"
[ "$(ls "$TMP/backups" | wc -l)" = "0" ] && ok "no safety backup was written" || bad "a safety backup was written for an empty database"
[ "$(count rehearsal_empty Account)" = "$SRC_ACCOUNTS" ] && ok "Account rows match the source ($SRC_ACCOUNTS)" || bad "Account rows differ: $(count rehearsal_empty Account) vs $SRC_ACCOUNTS"
[ "$(count rehearsal_empty _prisma_migrations)" = "$SRC_MIGRATIONS" ] && ok "migration history matches ($SRC_MIGRATIONS)" || bad "migration history differs"
grep -q "compose stop" "$SHIM_LOG" && ok "the application was stopped before the replace" || bad "the application was not stopped"
grep -q "compose up -d app" "$SHIM_LOG" && ok "the application was started again afterwards" || bad "the application was not restarted"
expect "runs verify.sh at the end" "verify.sh called" "$out"

echo "== 4. --replace on a database that HAS data: a verified safety backup of the current state is taken first, then it is replaced"
psql -X -q -d rehearsal_empty -c "INSERT INTO \"Company\"(id,name,\"signatureTemplate\",\"updatedAt\") VALUES ('rehearsal-marker','Marker','x',now())" >/dev/null
export POSTGRES_DB=rehearsal_empty
out="$(printf 'rehearsal_empty\n' | run bash deploy/restore-db.sh "$DUMP" --replace)"
expect "takes the safety backup" "Safety backup of the CURRENT database" "$out"
n="$(ls "$TMP/backups"/compass-*.dump 2>/dev/null | wc -l)"
[ "$n" = "1" ] && ok "exactly one safety backup file exists" || bad "expected 1 safety backup, found $n"
sb="$(ls "$TMP/backups"/compass-*.dump | head -1)"
pg_restore --list "$sb" >/dev/null 2>&1 && ok "the safety backup is a readable dump" || bad "the safety backup is not readable"
if pg_restore --list "$sb" | grep -Eq ' TABLE DATA public "?PaymentMethodCvv"? '; then bad "the safety backup contains CVV data"; else ok "the safety backup has no CVV data"; fi
[ "$(psql -X -q -At -d rehearsal_empty -c "SELECT count(*) FROM \"Company\" WHERE id='rehearsal-marker'")" = "0" ] && ok "the database really was replaced (the marker added after the backup is gone)" || bad "the marker survived: the database was not replaced"
[ "$(count rehearsal_empty Account)" = "$SRC_ACCOUNTS" ] && ok "Account rows match the source again" || bad "Account rows differ"

echo "== 5. a file that is not a PostgreSQL dump is refused before anything is stopped"
printf 'not a dump' > "$TMP/garbage.dump"
: > "$SHIM_LOG"
out="$(printf 'rehearsal_empty\n' | run bash deploy/restore-db.sh "$TMP/garbage.dump" --replace)"
expect "refuses a non-dump" "not a readable PostgreSQL custom-format dump" "$out"
grep -q "compose stop" "$SHIM_LOG" && bad "the application was stopped for a bad file" || ok "nothing was stopped"

echo "== 5b. a dump cut short by a single byte (its table of contents still reads fine) is refused before anything is stopped or dropped"
head -c $(($(wc -c < "$DUMP") - 1)) "$DUMP" > "$TMP/short.dump"
pg_restore --list "$TMP/short.dump" >/dev/null 2>&1 && ok "the listing check alone would accept it" || bad "the cut file is not the case this rehearses: even the listing fails"
before="$(count rehearsal_empty Account)"
: > "$SHIM_LOG"
out="$(printf 'rehearsal_empty\n' | run bash deploy/restore-db.sh "$TMP/short.dump" --replace)"
expect "refuses the incomplete dump" "incomplete or damaged .*Nothing was changed" "$out"
grep -q "compose stop" "$SHIM_LOG" && bad "the application was stopped for an incomplete file" || ok "nothing was stopped"
[ "$(count rehearsal_empty Account)" = "$before" ] && ok "the database is untouched" || bad "the database changed"
out="$(run bash deploy/restore-db.sh "$TMP/short.dump")"
expect "the test restore refuses it too" "incomplete or damaged" "$out"

# ---- From here on: the live database has data and a marker row; every failure must leave it exactly there. -----------------------------------------
export POSTGRES_DB=rehearsal_empty
mark() { psql -X -q -d rehearsal_empty -c "INSERT INTO \"Company\"(id,name,\"signatureTemplate\",\"updatedAt\") VALUES ('live-marker','Live','x',now()) ON CONFLICT DO NOTHING" >/dev/null; }
marker() { psql -X -q -At -d rehearsal_empty -c "SELECT count(*) FROM \"Company\" WHERE id='live-marker'" 2>/dev/null | tr -d '\r'; }
databases() { psql_admin -c "SELECT count(*) FROM pg_database WHERE datname LIKE 'rehearsal\\_empty\\_$1\\_%'" | tr -d '\r'; }
drop_kept() { for d in $(psql_admin -c "SELECT datname FROM pg_database WHERE datname LIKE 'rehearsal\\_empty\\_before\\_restore\\_%'" | tr -d '\r'); do psql_admin -c "DROP DATABASE $d WITH (FORCE)" >/dev/null; done; }
untouched() { # $1 = scenario, $2 = "stopped" when the site is allowed to have been stopped and must then be running again
  [ "$(marker)" = "1" ] && ok "$1: the live database still holds its data" || bad "$1: the live database changed or is gone"
  [ "$(databases restoring)" = "0" ] && ok "$1: no half-built database is left behind" || bad "$1: a temporary database was left behind"
  if [ "${2:-}" = "stopped" ]; then
    [ "$(grep -E '^compose (stop|up)' "$SHIM_LOG" | tail -1 | cut -d' ' -f2)" = "up" ] && ok "$1: the website was started again" || bad "$1: the website was left stopped"
  else
    grep -q "compose stop" "$SHIM_LOG" && bad "$1: the website was stopped" || ok "$1: the website was never stopped"
  fi
}
replace() { : > "$SHIM_LOG"; out="$(printf 'rehearsal_empty\n' | run bash deploy/restore-db.sh "$1" --replace)"; }
drop_kept
mark

echo "== 5c. an empty file"
: > "$TMP/empty.dump"
replace "$TMP/empty.dump"
expect "refuses it" "not a readable PostgreSQL custom-format dump" "$out"
untouched "empty file"

echo "== 5d. a complete, valid dump of some other database (no CRM tables)"
psql_admin -c "DROP DATABASE IF EXISTS rehearsal_other" -c "CREATE DATABASE rehearsal_other" >/dev/null
psql -X -q -d rehearsal_other -c "CREATE TABLE unrelated(x int)" >/dev/null
pg_dump -d rehearsal_other --format=custom -f "$TMP/other.dump"
replace "$TMP/other.dump"
expect "refuses to put it in place of the CRM" "does not contain the CRM's tables" "$out"
untouched "foreign dump"

echo "== 5p. a CRM dump with a core table missing, and one without its migration history"
for missing in Booking _prisma_migrations; do
  psql_admin -c "DROP DATABASE IF EXISTS rehearsal_partial" -c "CREATE DATABASE rehearsal_partial" >/dev/null
  pg_restore --exit-on-error --no-owner -d rehearsal_partial "$DUMP"
  psql -X -q -d rehearsal_partial -c "DROP TABLE \"$missing\" CASCADE" >/dev/null 2>&1
  pg_dump -d rehearsal_partial --format=custom -f "$TMP/partial.dump"
  replace "$TMP/partial.dump"
  expect "refuses a dump without $missing" "not a complete CRM database \(no $missing table\)" "$out"
  untouched "dump without $missing"
  out="$(run bash deploy/restore-db.sh "$TMP/partial.dump")"
  expect "the test restore reports it too ($missing)" "not a complete CRM database" "$out"
done

echo "== 5q. a dump damaged in the middle"
cp "$DUMP" "$TMP/damaged.dump"
size="$(wc -c < "$DUMP")"
printf '\377\000\377\000\377\000\377\000\377\000\377\000\377\000\377\000' | dd of="$TMP/damaged.dump" bs=1 seek=$((size / 2)) conv=notrunc status=none
cmp -s "$DUMP" "$TMP/damaged.dump" && bad "the damaged copy equals the original" || ok "the copy differs from the original"
replace "$TMP/damaged.dump"
expect "refuses it or fails while loading, before any switch" "incomplete or damaged|THE RESTORE FAILED|not a readable" "$out"
untouched "damaged dump" "$(grep -q 'compose stop' "$SHIM_LOG" && echo stopped)"

echo "== 5r. an encrypted file is refused with the way to decrypt it"
cp "$DUMP" "$TMP/backup.dump.age"
replace "$TMP/backup.dump.age"
expect "asks for decryption first" "age-encrypted. Decrypt it first" "$out"
untouched "encrypted file"

echo "== 5e. a complete dump that FAILS halfway through the restore (a materialized view that cannot be rebuilt)"
psql -X -q -d rehearsal_other -c 'CREATE TABLE "Account"(id int)' -c "INSERT INTO unrelated VALUES (2)" -c "CREATE MATERIALIZED VIEW broken AS SELECT 1/(x-1) AS y FROM unrelated" -c "INSERT INTO unrelated VALUES (1)" >/dev/null
pg_dump -d rehearsal_other --format=custom -f "$TMP/breaks.dump"
pg_restore --file=/dev/null "$TMP/breaks.dump" && ok "the file itself is complete and readable" || bad "the file is not the case this rehearses"
replace "$TMP/breaks.dump"
expect "reports the failure" "THE RESTORE FAILED while loading the backup" "$out"
expect "says the live database was not changed" "was not changed" "$out"
untouched "failing restore"

echo "== 5f. not enough free space for a second copy"
LOW_DISK=1; export LOW_DISK; replace "$DUMP"; unset LOW_DISK
expect "refuses before creating anything" "Not enough free space .*Nothing was changed" "$out"
untouched "low disk"

echo "== 5f2. a database backup with not enough free space for the dump is refused before anything is written (existing backups are not touched)"
ls "$TMP/backups" > "$TMP/backups.before"
LOW_DISK=1; export LOW_DISK; out="$(run bash deploy/backup-db.sh)"; unset LOW_DISK
expect "refuses, says so, and names the folder" "Not enough free space in .* No existing backup was touched" "$out"
ls "$TMP/backups" > "$TMP/backups.after"
cmp -s "$TMP/backups.before" "$TMP/backups.after" && ok "no file was written or removed in the backup folder" || bad "the backup folder changed"
untouched "low-disk backup"

echo "== 5g. the safety backup fails after the website was stopped"
FAIL_DUMP=1; export FAIL_DUMP; replace "$DUMP"; unset FAIL_DUMP
expect "stops there" "safety backup failed, so the databases were not switched" "$out"
untouched "failed safety backup" stopped

echo "== 5g2. the safety backup cannot be encrypted: no unencrypted or half-written file is left, and nothing is switched"
files_before="$(ls "$TMP/backups" | sort | tr '\n' ' ')"
sleep 1
FAIL_AGE=1; BACKUP_AGE_RECIPIENT=age1rehearsal; export FAIL_AGE BACKUP_AGE_RECIPIENT; replace "$DUMP"; unset FAIL_AGE BACKUP_AGE_RECIPIENT
expect "stops there" "safety backup failed, so the databases were not switched" "$out"
[ "$(ls "$TMP/backups" | sort | tr '\n' ' ')" = "$files_before" ] && ok "failed encryption: the backup folder is exactly as before" || bad "failed encryption left files: $(ls "$TMP/backups" | tr '\n' ' ')"
untouched "failed encryption" stopped

echo "== 5s. the process is terminated (SIGTERM) while the safety backup is being taken, after the website was stopped"
: > "$SHIM_LOG"
files_before="$(ls "$TMP/backups" | sort | tr '
' ' ')"
(cd "$TMP" && export SLOW_DUMP=1 && exec bash deploy/restore-db.sh "$DUMP" --replace <<<"rehearsal_empty" > "$TMP/interrupted2.log" 2>&1) &
pid=$!
for _ in $(seq 1 60); do grep -q "Safety backup of the CURRENT database" "$TMP/interrupted2.log" 2>/dev/null && break; sleep 0.5; done
sleep 1
# A terminal's Ctrl-C or a dropped SSH session signals the whole process group, so the safety-backup child (backup-db.sh) is signalled together with restore-db.sh.
for child in $(ps -l | awk -v p="$pid" '$2==p {print $1}'); do kill -TERM "$child" 2>/dev/null || true; done
kill -TERM "$pid"
code=0; wait "$pid" || code=$?
[ "$code" != "0" ] && ok "the terminated run ends with an error ($code)" || bad "the terminated run reported success"
untouched "termination during the safety backup" stopped
[ "$(ls "$TMP/backups" | grep -c 'partial\|\.tmp' || true)" = "0" ] && ok "no half-written backup file is left in the backup folder" || bad "a partial backup file was left: $(ls "$TMP/backups" | tr '
' ' ')"
[ "$(ls "$TMP/backups" | sort | tr '
' ' ')" = "$files_before" ] && ok "the backup folder is exactly as before" || bad "the backup folder changed: $(ls "$TMP/backups" | tr '
' ' ')"

echo "== 5h. the check whether the live database holds data gets no answer"
FAIL_STATE=1; export FAIL_STATE; replace "$DUMP"; unset FAIL_STATE
expect "refuses to guess" "Could not tell whether the current database holds data" "$out"
untouched "unanswered check" stopped

echo "== 5i. the switch itself is refused"
FAIL_SWITCH=1; export FAIL_SWITCH; replace "$DUMP"; unset FAIL_SWITCH
expect "reports it" "databases could not be switched" "$out"
untouched "refused switch" stopped
[ "$(databases before)" = "0" ] && ok "refused switch: the live database kept its name" || bad "the live database was renamed"

echo "== 5j. the session drops (SIGHUP) while the backup is being loaded"
: > "$SHIM_LOG"
(cd "$TMP" && export SLOW_CREATE=1 && exec bash deploy/restore-db.sh "$DUMP" --replace <<<"rehearsal_empty" > "$TMP/interrupted.log" 2>&1) &
pid=$!
for _ in $(seq 1 60); do grep -q "Loading the backup" "$TMP/interrupted.log" 2>/dev/null && break; sleep 0.5; done
sleep 1
kill -HUP "$pid"
code=0; wait "$pid" || code=$?
[ "$code" != "0" ] && ok "the interrupted run ends with an error ($code)" || bad "the interrupted run reported success"
untouched "interrupted restore"

echo "== 5k. a successful replace keeps the previous database, without its retained security codes, and keeps old backup files"
psql -X -q -d rehearsal_empty -c "SET session_replication_role = replica" -c "INSERT INTO \"PaymentMethodCvv\"(\"paymentMethodId\",\"signedAt\",\"expiresAt\",\"destroyedAt\",\"destroyedReason\") VALUES ('rehearsal-cvv',now(),now() + interval '24 hours',now(),'EXPIRED')" >/dev/null
old="$TMP/backups/compass-20200101T000000Z.dump"
cp "$DUMP" "$old" && touch -d "40 days ago" "$old"
replace "$old"
expect "completes" "Restore completed" "$out"
[ -f "$old" ] && ok "the old backup being restored is still there after the safety backup" || bad "the file being restored was pruned"
[ "$(marker)" = "0" ] && ok "the live database is the restored one" || bad "the database was not replaced"
kept="$(psql_admin -c "SELECT datname FROM pg_database WHERE datname LIKE 'rehearsal\\_empty\\_before\\_restore\\_%'" | tr -d '\r')"
[ -n "$kept" ] && ok "the previous database is kept as $kept" || bad "no previous database was kept"
[ "$(psql -X -q -At -d "$kept" -c "SELECT count(*) FROM \"Company\" WHERE id='live-marker'" | tr -d '\r')" = "1" ] && ok "it still holds the previous data" || bad "the kept database lost data"
[ "$(psql -X -q -At -d "$kept" -c 'SELECT count(*) FROM "PaymentMethodCvv"' | tr -d '\r')" = "0" ] && ok "its retained security codes were removed" || bad "security codes survived in the kept copy"
expect "prints how to remove it" "dropdb .*$kept" "$out"

echo "== 5k2. a second replace afterwards keeps its own copy too (two kept databases, nothing overwritten)"
first_out="$out"
sleep 2
mark
replace "$old"
expect "completes again" "Restore completed" "$out"
expect "lists the copy left by the earlier restore" "Databases left by earlier restores" "$out"
[ "$(databases before)" = "2" ] && ok "both previous databases are kept" || bad "expected 2 kept databases, found $(databases before)"
newest="$(psql_admin -c "SELECT datname FROM pg_database WHERE datname LIKE 'rehearsal\\_empty\\_before\\_restore\\_%' ORDER BY datname DESC LIMIT 1" | tr -d '\r')"
psql_admin -c "DROP DATABASE $newest WITH (FORCE)" >/dev/null
out="$first_out" # the next scenario follows the commands printed by the first replace

echo "== 5l. the printed way back really brings the previous database back"
undo="$(grep -m1 -- "^  echo 'ALTER DATABASE" <<<"$out")"
[ -n "$undo" ] && ok "the command was printed" || bad "no undo command was printed"
back="$(cd "$TMP" && bash -c "$undo" 2>&1)" || { bad "the printed command failed"; printf '%s\n' "$back" | tail -5; }
[ "$(marker)" = "1" ] && ok "the previous data is live again" || bad "the undo did not restore the previous database"
for d in $(psql_admin -c "SELECT datname FROM pg_database WHERE datname LIKE 'rehearsal\\_empty\\_rejected\\_%'" | tr -d '\r'); do psql_admin -c "DROP DATABASE $d WITH (FORCE)" >/dev/null; done

echo "== 5m. the website does not come up healthy on the restored database"
: > "$SHIM_LOG"
out="$(printf 'rehearsal_empty\n' | SHIM_HEALTH=unhealthy RESTORE_HEALTH_TIMEOUT=5 run bash deploy/restore-db.sh "$DUMP" --replace)"
expect "says so" "did not come up healthy" "$out"
expect "prints the way back" "To go back to the previous database" "$out"
[ "$(databases before)" = "1" ] && ok "the previous database is still there" || bad "the previous database is gone"
drop_kept

codes() { psql -X -q -At -d "$1" -c 'SELECT count(*) FROM "PaymentMethodCvv"' | tr -d '\r'; }
kept_name() { psql_admin -c "SELECT datname FROM pg_database WHERE datname LIKE 'rehearsal\\_empty\\_before\\_restore\\_%'" | tr -d '\r'; }
add_code() { psql -X -q -d rehearsal_empty -c "SET session_replication_role = replica" -c "INSERT INTO \"PaymentMethodCvv\"(\"paymentMethodId\",\"signedAt\",\"expiresAt\",\"destroyedAt\",\"destroyedReason\") VALUES ('rehearsal-cvv',now(),now() + interval '24 hours',now(),'EXPIRED') ON CONFLICT DO NOTHING" >/dev/null; }
after_interrupted_switch() { # $1 = scenario, $2 = output
  expect "$1: says the switch happened (never that nothing changed)" "databases WERE switched" "$2"
  grep -q "was not changed" <<<"$2" && bad "$1: claims the live database was not changed" || ok "$1: does not claim the database is unchanged"
  [ "$(marker)" = "0" ] && ok "$1: the live database is the restored one" || bad "$1: the live database is not the restored one"
  local k; k="$(kept_name)"
  [ -n "$k" ] && ok "$1: the previous database is kept as $k" || { bad "$1: the previous database is gone"; return; }
  [ "$(codes "$k")" = "0" ] && ok "$1: the kept copy holds no security codes" || bad "$1: security codes survived in the kept copy"
  [ "$(grep -E '^compose (stop|up)' "$SHIM_LOG" | tail -1 | cut -d' ' -f2)" = "up" ] && ok "$1: the website was started again" || bad "$1: the website was left stopped"
  expect "$1: prints the way back" "To go back to the previous database" "$2"
}

echo "== 5n. the connection is lost just after the server committed the switch"
drop_kept; mark; add_code
FAIL_AFTER_SWITCH=1; export FAIL_AFTER_SWITCH; replace "$DUMP"; unset FAIL_AFTER_SWITCH
after_interrupted_switch "lost connection at the switch" "$out"
drop_kept

echo "== 5o. the session drops (SIGHUP) after the switch, while the security codes are being removed"
mark; add_code
: > "$SHIM_LOG"
(cd "$TMP" && export SLOW_TRUNCATE=1 && exec bash deploy/restore-db.sh "$DUMP" --replace <<<"rehearsal_empty" > "$TMP/interrupted-after.log" 2>&1) &
pid=$!
for _ in $(seq 1 120); do grep -q "Restore completed" "$TMP/interrupted-after.log" 2>/dev/null && break; sleep 0.5; done
sleep 2
kill -HUP "$pid"
code=0; wait "$pid" || code=$?
[ "$code" != "0" ] && ok "the interrupted run ends with an error ($code)" || bad "the interrupted run reported success"
after_interrupted_switch "interrupted after the switch" "$(cat "$TMP/interrupted-after.log")"
drop_kept

echo "== 5t. encrypted backups end to end: the safety backup exists only encrypted, and the decrypted copy restores"
psql_admin -c "DROP DATABASE IF EXISTS rehearsal_empty" -c "CREATE DATABASE rehearsal_empty" >/dev/null
rm -f "$TMP/backups/"*
replace "$DUMP" # a brand-new empty database: loads the dump, so the next replace has data to back up
BACKUP_AGE_RECIPIENT=age1rehearsal; export BACKUP_AGE_RECIPIENT; replace "$DUMP"; unset BACKUP_AGE_RECIPIENT
expect "completes" "Restore completed" "$out"
[ "$(ls "$TMP/backups" | grep -c '\.dump$' || true)" = "0" ] && ok "no unencrypted backup is left in the backup folder" || bad "an unencrypted backup was left: $(ls "$TMP/backups" | tr '
' ' ')"
enc="$(ls "$TMP/backups" | grep '\.dump\.age$' | head -1 || true)"
[ -n "$enc" ] && ok "the safety backup exists as $enc" || bad "no encrypted safety backup was written"
if [ -n "$enc" ]; then
  tail -c +22 "$TMP/backups/$enc" > "$TMP/decrypted.dump" # the stand-in 'age' only prefixes its header, so removing it gives the decrypted file the operator would produce with: age -d -i key.txt file.age > file.dump
  verify_out="$(run bash deploy/restore-db.sh "$TMP/decrypted.dump")"
  expect "the decrypted copy passes a test restore" "Test restore OK" "$verify_out"
  case "$(run bash deploy/restore-db.sh "$TMP/backups/$enc")" in *"age-encrypted"*) ok "the encrypted file itself is refused with the way to decrypt it" ;; *) bad "the encrypted file was not refused" ;; esac
fi

echo "== 6. rollback.sh refuses while a contact-only sequence enrollment is open (the previous release would stop ALL sequence sending), and proceeds once it is ended"
export POSTGRES_DB=rehearsal_empty
# the dump under test may itself hold contact-only enrollments: end them so this scenario starts from none
psql -X -q -d rehearsal_empty -c "UPDATE \"SequenceEnrollment\" SET status='UNSUBSCRIBED' WHERE \"leadId\" IS NULL" >/dev/null
psql -X -q -d rehearsal_empty -c "INSERT INTO \"Company\"(id,name,\"signatureTemplate\",\"updatedAt\") VALUES ('rb-co','C','x',now()) ON CONFLICT DO NOTHING" -c "INSERT INTO \"Account\"(id,\"fullName\",email,role,status,\"companyId\",\"updatedAt\") VALUES ('rb-a','A','rb@example.test','TRAVEL_AGENT','ACTIVE','rb-co',now())" -c "INSERT INTO \"Contact\"(id,\"firstName\",\"lastName\",\"companyId\",\"updatedAt\") VALUES ('rb-c','C','O','rb-co',now())" -c "INSERT INTO \"Sequence\"(id,name,\"createdById\",\"updatedAt\") VALUES ('rb-s','S','rb-a',now())" -c "INSERT INTO \"SequenceEnrollment\"(id,\"sequenceId\",\"contactId\",\"leadId\",status) VALUES ('rb-e','rb-s','rb-c',NULL,'ACTIVE')" >/dev/null
: > "$SHIM_LOG"
out="$(ASSUME_YES=1 run bash deploy/rollback.sh rehearsal)"
expect "refuses with the count and the instructions" "1 contact-only sequence enrollment.* Nothing was changed" "$out"
grep -q "compose up" "$SHIM_LOG" && bad "the application was restarted despite the refusal" || ok "nothing was restarted"
[ "$(psql -X -q -At -d rehearsal_empty -c "SELECT count(*) FROM \"SequenceEnrollment\" WHERE id='rb-e'")" = "1" ] && ok "the enrollment was left exactly as it was (never deleted by the script)" || bad "the enrollment was touched"
psql -X -q -d rehearsal_empty -c "UPDATE \"SequenceEnrollment\" SET status='UNSUBSCRIBED' WHERE id='rb-e'" >/dev/null
out="$(ASSUME_YES=1 run bash deploy/rollback.sh rehearsal)"
expect "proceeds once it has been ended" "Application is running compass-tools:rehearsal" "$out"
grep -q "compose up" "$SHIM_LOG" && ok "the application was restarted on the chosen image" || bad "no restart"

echo
echo "restore rehearsal: $pass passed, $fail failed"
[ "$fail" = "0" ]
