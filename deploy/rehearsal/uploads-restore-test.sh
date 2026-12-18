#!/usr/bin/env bash
# Tests deploy/backup-uploads.sh and restore-uploads.sh on throw-away files, WITHOUT Docker: a stand-in for `docker` runs the commands the scripts would run in a
# container on a temporary folder instead of /var/lib/compass-tools/uploads. No database, no network. It proves the script logic, not Docker.
#
#   bash deploy/rehearsal/uploads-restore-test.sh
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
pass=0
fail=0
ok() { pass=$((pass + 1)); echo "  ok   $1"; }
bad() { fail=$((fail + 1)); echo "  FAIL $1"; }
expect() { if grep -Eq -- "$2" <<<"$3"; then ok "$1"; else bad "$1 (wanted /$2/)"; printf '%s\n' "$3" | tail -12 | sed 's/^/        | /'; fi; }

mkdir -p "$TMP/app/deploy" "$TMP/bin" "$TMP/backups"
cp "$REPO"/deploy/*.sh "$TMP/app/deploy/"
printf 'X=1\n' > "$TMP/app/.env"
cat > "$TMP/bin/docker" <<'EOF'
#!/usr/bin/env bash
# Stand-in: only the calls these two scripts make.
log() { printf '%s\n' "$*" >> "$SHIM_LOG"; }
case "$1" in
  compose)
    shift
    case "$1" in
      ps) echo shim-app ;;
      stop | up) log "compose $*" ;;
      config) exit 0 ;;
      run)
        shift
        while [ "$1" != "--entrypoint" ]; do shift; done
        entry="$2"; shift 3 # --entrypoint <cmd> app
        args=()
        # Inside a shell script the folder is substituted quoted (the test folder may contain spaces; the container path never does).
        sub="$UPLOADS"
        [ "$entry" = "sh" ] && sub="'$UPLOADS'"
        for a in "$@"; do args+=("${a//\/var\/lib\/compass-tools\/uploads/$sub}"); done
        if [ "$entry" = "tar" ] && [ "${FAIL_ARCHIVE:-0}" = "1" ]; then exit 3; fi
        if [ "$entry" = "sh" ] && [ "${FAIL_UNPACK:-0}" = "1" ] && [[ "${args[*]}" == *"tar -xf"* ]]; then echo partial > "$UPLOADS/partial-file"; cat > /dev/null; echo "stand-in: unpacking failed" >&2; exit 5; fi
        exec "$entry" "${args[@]}"
        ;;
      *) echo "docker shim: compose $1 not supported" >&2; exit 90 ;;
    esac
    ;;
  inspect) case "$*" in *Health*) echo "${SHIM_HEALTH:-healthy}" ;; *Config.Image*) echo compass-tools:test ;; esac ;;
  image) case "$*" in *compass-tools-tools*) exit 1 ;; *) exit 0 ;; esac ;;
  *) echo "docker shim: $1 not supported" >&2; exit 90 ;;
esac
EOF
cat > "$TMP/bin/age" <<'EOF'
#!/usr/bin/env bash
# Stand-in: writes part of the output and fails when asked to; otherwise writes age's real 21-byte header in front of the unchanged input (it does NOT encrypt).
while [ "$1" != "-o" ]; do shift; done
if [ "${FAIL_AGE:-0}" = "1" ]; then printf 'half' > "$2"; echo "stand-in: age failed" >&2; exit 1; fi
{ printf 'age-encryption.org/v1'; cat "$3"; } > "$2"
EOF
# `stat` on Windows cannot report mode 600 for .env.
printf '#!/usr/bin/env bash\nif [ "${*: -1}" = ".env" ]; then echo 600; else exec "$REAL_STAT" "$@"; fi\n' > "$TMP/bin/stat"
export REAL_STAT="$(command -v stat)"
chmod +x "$TMP/bin/"*
export PATH="$TMP/bin:$PATH" SHIM_LOG="$TMP/shim.log" APP_VERSION=test BACKUP_DIR="$TMP/backups" UPLOADS="$TMP/uploads"
run() { (cd "$TMP/app" && "$@") 2>&1 || true; }

name() { printf '%064d' "$1"; }
fresh_uploads() { rm -rf "$UPLOADS"; mkdir -p "$UPLOADS/ab"; echo "$1" > "$UPLOADS/ab/$(name 1)"; }

echo "== 1. a good backup"
fresh_uploads original
out="$(run bash deploy/backup-uploads.sh)"
expect "writes the archive" "Uploads backup written" "$out"
archive="$(ls "$TMP"/backups/uploads-*.tar.gz | head -1)"

echo "== 2. a failed encryption leaves nothing unencrypted and nothing half-written"
rm -f "$TMP"/backups/*
sleep 1
out="$(FAIL_AGE=1 BACKUP_AGE_RECIPIENT=age1test run bash deploy/backup-uploads.sh)"
expect "reports the failure" "age failed" "$out"
[ -z "$(ls "$TMP/backups")" ] && ok "the backup folder is empty" || bad "left behind: $(ls "$TMP/backups")"
sleep 1
out="$(BACKUP_AGE_RECIPIENT=age1test run bash deploy/backup-uploads.sh)"
[ "$(ls "$TMP/backups" | grep -c '\.tar\.gz$')" = "0" ] && [ "$(ls "$TMP/backups" | grep -c '\.age$')" = "1" ] && ok "a successful one leaves only the encrypted file" || bad "files: $(ls "$TMP/backups")"
tail -c +22 "$(ls "$TMP"/backups/*.age)" > "$TMP/good.tar.gz" # remove the stand-in's header: the decrypted file the operator would produce with age -d

echo "== 3. a successful restore keeps the previous files aside and starts the website"
fresh_uploads changed
: > "$SHIM_LOG"
out="$(printf 'RESTORE\n' | run bash deploy/restore-uploads.sh "$TMP/good.tar.gz" --replace)"
expect "restores" "Files restored" "$out"
[ "$(cat "$UPLOADS/ab/$(name 1)")" = "original" ] && ok "the archived file is live again" || bad "the file was not restored"
grep -rq changed "$UPLOADS"/.before-restore-* && ok "the previous file is kept aside" || bad "the previous file is gone"
grep -q "compose up -d app" "$SHIM_LOG" && ok "the website was started" || bad "not started"
grep -q "DID NOT FINISH" <<<"$out" && bad "reported a failure" || ok "no failure reported"

echo "== 4. unpacking fails: the way back is printed, and it works"
fresh_uploads live-now
: > "$SHIM_LOG"
out="$(printf 'RESTORE\n' | FAIL_UNPACK=1 run bash deploy/restore-uploads.sh "$TMP/good.tar.gz" --replace)"
expect "says it did not finish" "DID NOT FINISH \(while unpacking the archive\)" "$out"
expect "prints how to put the files back" "before-restore-failed-" "$out"
expect "prints how to start the website" "compose.sh up -d app" "$out"
undo="$(grep -m1 -- "^  bash deploy/compose.sh run" <<<"$out")"
cp "$TMP/bin/docker" "$TMP/app/deploy/compose.sh.stand-in"
printf '#!/usr/bin/env bash\nexec docker compose "$@"\n' > "$TMP/app/deploy/compose.sh"
back="$(cd "$TMP/app" && bash -c "$undo" 2>&1)" || { bad "the printed command failed"; printf '%s\n' "$back" | tail -5; }
[ "$(cat "$UPLOADS/ab/$(name 1)" 2>/dev/null)" = "live-now" ] && ok "the previous files are live again" || bad "the previous files were not restored"
ls "$UPLOADS"/.before-restore-failed-*/partial-file > /dev/null 2>&1 && ok "what had been unpacked is kept, not deleted" || bad "the partial files are missing"

echo "== 5. the website does not come up: the way back is printed"
fresh_uploads live-again
out="$(printf 'RESTORE\n' | SHIM_HEALTH=exited run bash deploy/restore-uploads.sh "$TMP/good.tar.gz" --replace)"
expect "says it did not finish" "DID NOT FINISH \(while starting the website\)" "$out"
expect "prints how to put the files back" "before-restore-failed-" "$out"

echo "== 6. a wrong confirmation changes nothing and prints no recovery"
fresh_uploads untouched
out="$(printf 'no\n' | run bash deploy/restore-uploads.sh "$TMP/good.tar.gz" --replace)"
expect "refuses" "Nothing was changed" "$out"
grep -q "DID NOT FINISH" <<<"$out" && bad "printed recovery steps although nothing was stopped" || ok "no recovery steps needed"

echo
echo "uploads backup and restore: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
