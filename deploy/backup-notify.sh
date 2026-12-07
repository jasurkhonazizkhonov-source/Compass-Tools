#!/usr/bin/env bash
# Tells someone how the scheduled backup went. Run by the systemd units (deploy/systemd): "success" after every step succeeded, "failure" when any failed.
#
#   bash deploy/backup-notify.sh success|failure
#
# * writes a small marker (last-success / last-failure, a UTC time) in BACKUP_DIR, which deploy/backup-check.sh reads;
# * failure: logs an error to the system journal and, when BACKUP_ALERT_URL is set, POSTs one line of text to it (an e-mail gateway, chat webhook or
#   monitoring endpoint of your choice);
# * success: when BACKUP_HEARTBEAT_URL is set, calls it - a monitor that expects a daily call then alerts when backups silently stop (timer disabled,
#   server off), which no failure message can report.
# The URLs are secrets (they usually carry a token): they are never printed. Put them in /etc/compass-tools/backup-alert.env (mode 600). A notification
# that cannot be delivered is reported but never turns a good backup into a failed one. No backup content, file name or credential is sent.
set -u
BACKUP_DIR="${BACKUP_DIR:-/var/backups/compass-tools}"
outcome="${1:-}"
case "$outcome" in success | failure) ;; *) echo "usage: backup-notify.sh success|failure" >&2; exit 2 ;; esac
now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
( umask 077; mkdir -p "$BACKUP_DIR" && printf '%s\n' "$now" > "$BACKUP_DIR/last-$outcome" ) || echo "could not write the last-$outcome marker in $BACKUP_DIR" >&2

call() { # call <curl arguments...>; the address is read from stdin so it never appears in the process list or in an error message
  curl --silent --fail --max-time 20 --retry 2 --output /dev/null --config - "$@" 2>/dev/null
}

if [ "$outcome" = "failure" ]; then
  message="Compass Tools backup FAILED on $(hostname) at $now. Check: journalctl -u compass-tools-backup.service"
  command -v logger >/dev/null 2>&1 && logger -p daemon.err -t compass-tools-backup -- "$message"
  echo "$message" >&2
  if [ -n "${BACKUP_ALERT_URL:-}" ]; then
    printf 'url = "%s"\n' "$BACKUP_ALERT_URL" | call --data-binary "$message" -H "Content-Type: text/plain; charset=utf-8" && echo "alert sent" || echo "the alert could NOT be delivered" >&2
  else
    echo "no BACKUP_ALERT_URL is set: nobody was alerted beyond this log" >&2
  fi
else
  if [ -n "${BACKUP_HEARTBEAT_URL:-}" ]; then
    printf 'url = "%s"\n' "$BACKUP_HEARTBEAT_URL" | call && echo "heartbeat sent" || echo "the heartbeat could NOT be delivered" >&2
  fi
  echo "backup succeeded at $now"
fi
exit 0
