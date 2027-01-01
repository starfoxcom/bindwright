#!/bin/sh
# Runs after every job of a self-hosted runner on Linux or macOS, which the runner's .env names in
# ACTIONS_RUNNER_HOOK_JOB_COMPLETED. It deletes what no later job opens, then the oldest tool
# versions while the runner's folder is over RUNNER_DISK_MB (3000 unless the .env sets it). A
# runner takes one job at a time, so nothing of its own folder is in use meanwhile.

# The runner starts this with `bash -e`, where one failed delete would end it and fail the job.
set +e
set -u

# RUNNER_WORKSPACE is <runner>/_work/<repo>. A folder without a registration is no runner's.
work=$(cd "${RUNNER_WORKSPACE:-/nonexistent}/.." 2>/dev/null && pwd -P) || exit 0
runner=$(dirname "$work")
[ -f "$runner/.runner" ] || exit 0

limit_mb="${RUNNER_DISK_MB:-3000}"
case "$limit_mb" in
  *[!0-9]*)
    echo "RUNNER_DISK_MB in this runner's .env is '$limit_mb', not a whole number of MB, so 3000 is used."
    limit_mb=3000
    ;;
esac

# The next job deletes the downloaded actions and fetches its own.
rm -rf "$work/_actions"

# The runner keeps its logs for a month.
find "$runner/_diag" -maxdepth 1 -type f -name '*.log' -mmin +1440 -exec rm -f {} + 2>/dev/null

# Claude Code keeps the sessions of a folder under its path, with a dash for every other character.
# Only those of this runner's work folder go, since the account may be a person's own, and the notes
# in `memory` stay, as they do when Claude Code deletes old sessions itself.
sessions="${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}/projects"
own=$(printf '%s' "$work" | sed 's/[^A-Za-z0-9]/-/g')
for folder in "$sessions/$own"-*; do
  [ -d "$folder" ] || continue
  find "$folder" -type f -mmin +1440 ! -path '*/memory/*' -exec rm -f {} + 2>/dev/null
  find "$folder" -depth -type d -empty -exec rmdir {} \; 2>/dev/null
done

# A program that runner-share.sh mounted here is one copy for every runner, so it counts against none of them.
# macOS has no `mountpoint`, and no shared program either.
shared_kb=0
for part in "$runner/bin" "$runner/externals"; do
  mountpoint -q "$part" 2>/dev/null || continue
  part_kb=$(du -sk "$part" 2>/dev/null)
  part_kb="${part_kb%%[!0-9]*}"
  shared_kb=$((shared_kb + ${part_kb:-0}))
done

# `du` leaves out a folder it may not read, as a container job that runs as root can leave one, and
# then fails: what it prints is the least the runner holds.
measure() {
  kb=$(du -sk "$runner" 2>/dev/null)
  du_exit=$?
  kb="${kb%%[!0-9]*}"
  used_mb=$(((${kb:-0} - shared_kb) / 1024))
}

# A tool version is <tool>/<version>; a job that needs a deleted one downloads it again. `find` follows
# no link here, so a tool folder linked in from elsewhere, which other runners may use, stays.
find "$work/_tool" -mindepth 2 -maxdepth 2 -type d -exec ls -1dtr {} + 2>/dev/null | while IFS= read -r version; do
  measure
  [ "$used_mb" -gt "$limit_mb" ] || break
  rm -rf "$version"
done

measure
least=""
[ "$du_exit" -eq 0 ] || least="at least "
if [ "$used_mb" -gt "$limit_mb" ]; then
  echo "This runner holds $least$used_mb MB after the clean-up, over its limit of $limit_mb MB" \
    "(RUNNER_DISK_MB in its .env)."
elif [ "$du_exit" -ne 0 ]; then
  echo "This runner holds more than the $used_mb MB measured, since part of its folder could not be read." \
    "It may be over its limit of $limit_mb MB (RUNNER_DISK_MB in its .env)."
fi
exit 0
