# shellcheck shell=bash
# Which old backups may be deleted. Sourced by backup-db.sh and backup-uploads.sh; deploy/rehearsal/backup-retention-test.sh tests it.
#
# A backup file is deleted only when ALL of these hold:
#   1. it is older than KEEP_DAYS;
#   2. it is not one of the newest BACKUP_KEEP_MIN files of its kind (default 7) - so after a long run of failed backups the first good one does not
#      wipe the history that still exists;
#   3. no file named "<backup>.keep" lies beside it - `touch <backup>.keep` protects one backup for as long as the marker exists.
# Nothing here deletes sooner than before: the two extra rules only keep more.

# prune_backups <dir> <keep_days> <name-glob> [<name-glob> ...]
prune_backups() {
  local dir="$1" keep_days="$2"
  shift 2
  local keep_min="${BACKUP_KEEP_MIN:-7}"
  case "$keep_min" in '' | *[!0-9]*) echo "BACKUP_KEEP_MIN must be a whole number; nothing was pruned." >&2; return 1 ;; esac
  local names=() pattern
  for pattern in "$@"; do
    [ "${#names[@]}" -gt 0 ] && names+=(-o)
    names+=(-name "$pattern")
  done
  local index=0 file name
  # Newest first: the names carry a UTC timestamp, so name order is age order (a copy with a changed modification time keeps its place).
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    file="$dir/$name"
    index=$((index + 1))
    [ "$index" -gt "$keep_min" ] || continue
    [ -e "$file.keep" ] && { echo "kept (marked with .keep): $file"; continue; }
    [ -n "$(find "$file" -maxdepth 0 -type f -mtime "+$keep_days" 2>/dev/null)" ] || continue
    rm -f -- "$file" && echo "removed: $file"
  done < <(find "$dir" -maxdepth 1 -type f \( "${names[@]}" \) | sed 's|.*/||' | sort -r)
}
