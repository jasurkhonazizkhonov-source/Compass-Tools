#!/usr/bin/env bash
# Tests deploy/backup-retention.sh, backup-notify.sh and backup-check.sh on throw-away files. No Docker, no database, no network (curl is a stand-in).
#
#   bash deploy/rehearsal/backup-retention-test.sh
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY="$HERE/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
pass=0
fail=0
ok() { pass=$((pass + 1)); echo "  ok   $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL $1"; }
there() { [ -e "$1" ] && ok "$2" || bad "$2 (missing: ${1##*/})"; }
gone() { [ ! -e "$1" ] && ok "$2" || bad "$2 (still there: ${1##*/})"; }

# shellcheck source=../backup-retention.sh
source "$DEPLOY/backup-retention.sh"

make() { printf 'x' > "$1"; touch -d "$2 days ago" "$1"; }

echo "== 1. only old files beyond the newest BACKUP_KEEP_MIN are removed"
D="$TMP/one"; mkdir -p "$D"
for i in 01 02 03 04 05 06 07 08 09 10; do make "$D/compass-202601${i}T000000Z.dump.age" "$((60 - 10#$i))"; done
make "$D/compass-20251201T000000Z.dump" 90
make "$D/notes.txt" 400
BACKUP_KEEP_MIN=3 prune_backups "$D" 14 'compass-*.dump' 'compass-*.dump.age' > "$TMP/log"
for i in 10 09 08; do there "$D/compass-202601${i}T000000Z.dump.age" "newest $i kept although older than 14 days"; done
for i in 07 01; do gone "$D/compass-202601${i}T000000Z.dump.age" "old $i removed"; done
gone "$D/compass-20251201T000000Z.dump" "old unencrypted dump removed"
there "$D/notes.txt" "a file that is not a backup is never touched"

echo "== 2. recent files are never removed, whatever the minimum"
D="$TMP/two"; mkdir -p "$D"
for i in 1 2 3 4 5; do make "$D/compass-2026020${i}T000000Z.dump" 3; done
BACKUP_KEEP_MIN=0 prune_backups "$D" 14 'compass-*.dump' 'compass-*.dump.age' > /dev/null
[ "$(ls "$D" | wc -l)" -eq 5 ] && ok "all 5 recent backups kept" || bad "a recent backup was removed"

echo "== 3. a .keep marker protects one backup"
D="$TMP/three"; mkdir -p "$D"
make "$D/compass-20260101T000000Z.dump.age" 100; make "$D/compass-20260102T000000Z.dump.age" 99; : > "$D/compass-20260101T000000Z.dump.age.keep"
BACKUP_KEEP_MIN=0 prune_backups "$D" 14 'compass-*.dump' 'compass-*.dump.age' > "$TMP/log"
there "$D/compass-20260101T000000Z.dump.age" "the marked backup stays"
there "$D/compass-20260101T000000Z.dump.age.keep" "the marker stays"
gone "$D/compass-20260102T000000Z.dump.age" "the unmarked one goes"
grep -q "kept (marked with .keep)" "$TMP/log" && ok "the script says why it kept it" || bad "no message for the kept file"

echo "== 4. the default minimum is 7, and a long gap of failures does not wipe history"
D="$TMP/four"; mkdir -p "$D"
for i in 1 2 3 4 5 6 7 8; do make "$D/compass-2026030${i}T000000Z.dump" 40; done
make "$D/compass-20260420T000000Z.dump" 0
( unset BACKUP_KEEP_MIN; prune_backups "$D" 14 'compass-*.dump' 'compass-*.dump.age' > /dev/null )
[ "$(ls "$D" | wc -l)" -eq 7 ] && ok "7 newest kept after a 40-day gap" || bad "expected 7 files, found $(ls "$D" | wc -l)"

echo "== 5. an invalid minimum removes nothing"
D="$TMP/five"; mkdir -p "$D"; make "$D/compass-20260101T000000Z.dump" 100
BACKUP_KEEP_MIN=abc prune_backups "$D" 14 'compass-*.dump' 'compass-*.dump.age' > /dev/null 2>&1 && bad "accepted an invalid minimum" || ok "refused"
there "$D/compass-20260101T000000Z.dump" "nothing removed"

echo "== 6. notifications: alert on failure, heartbeat on success, the address never printed"
mkdir -p "$TMP/bin" "$TMP/n"
cat > "$TMP/bin/curl" <<'EOF'
#!/usr/bin/env bash
{ echo "ARGS $*"; cat; echo; } >> "$CURL_LOG"
exit "${CURL_EXIT:-0}"
EOF
chmod +x "$TMP/bin/curl"
export CURL_LOG="$TMP/curl.log"
secret="https://alerts.example.test/hook/secret-token-123"
out="$(PATH="$TMP/bin:$PATH" BACKUP_DIR="$TMP/n" BACKUP_ALERT_URL="$secret" bash "$DEPLOY/backup-notify.sh" failure 2>&1)"; code=$?
[ "$code" -eq 0 ] && ok "failure notification exits 0" || bad "exit $code"
case "$out" in *"alert sent"*) ok "alert delivered" ;; *) bad "no alert: $out" ;; esac
case "$out" in *secret-token*) bad "the address was printed" ;; *) ok "the address is not printed" ;; esac
grep -q "ARGS.*secret-token" "$CURL_LOG" && bad "the address is on the command line" || ok "the address is not on the command line"
grep -q 'url = "https://alerts.example.test/hook/secret-token-123"' "$CURL_LOG" && ok "curl received the address on stdin" || bad "curl did not receive the address"
there "$TMP/n/last-failure" "failure marker written"
: > "$CURL_LOG"
out="$(PATH="$TMP/bin:$PATH" CURL_EXIT=22 BACKUP_DIR="$TMP/n" BACKUP_HEARTBEAT_URL="$secret" bash "$DEPLOY/backup-notify.sh" success 2>&1)"; code=$?
[ "$code" -eq 0 ] && ok "an undeliverable heartbeat does not fail a good backup" || bad "exit $code"
case "$out" in *"could NOT be delivered"*) ok "and says so" ;; *) bad "silent: $out" ;; esac
there "$TMP/n/last-success" "success marker written"
out="$(BACKUP_DIR="$TMP/n" bash "$DEPLOY/backup-notify.sh" failure 2>&1)"
case "$out" in *"nobody was alerted"*) ok "an unset alert address is stated" ;; *) bad "silent without an address" ;; esac

echo "== 7. backup-check: fresh, stale, failed, missing"
D="$TMP/c"; mkdir -p "$D"
BACKUP_DIR="$D" bash "$DEPLOY/backup-check.sh" > /dev/null && bad "an empty folder passed" || ok "no backups: unhealthy"
make "$D/compass-20260101T000000Z.dump" 0; make "$D/uploads-20260101T000000Z.tar.gz" 0
BACKUP_DIR="$D" bash "$DEPLOY/backup-check.sh" > /dev/null && ok "fresh backups: healthy" || bad "fresh backups failed the check"
printf '2026-01-02T00:00:00Z\n' > "$D/last-failure"; printf '2026-01-01T00:00:00Z\n' > "$D/last-success"
BACKUP_DIR="$D" bash "$DEPLOY/backup-check.sh" > /dev/null && bad "a newer failure passed" || ok "a failure after the last success: unhealthy"
printf '2026-01-03T00:00:00Z\n' > "$D/last-success"
BACKUP_DIR="$D" bash "$DEPLOY/backup-check.sh" > /dev/null && ok "a later success clears it" || bad "still unhealthy after a success"
touch -d "3 days ago" "$D/compass-20260101T000000Z.dump"
BACKUP_DIR="$D" bash "$DEPLOY/backup-check.sh" > /dev/null && bad "a stale database backup passed" || ok "stale database backup: unhealthy"
touch "$D/compass-20260101T000000Z.dump"; : > "$D/compass-20260102T000000Z.dump"
BACKUP_DIR="$D" bash "$DEPLOY/backup-check.sh" > /dev/null && bad "an empty newest backup passed" || ok "empty newest backup: unhealthy"

echo
echo "backup retention and alerts: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
