#!/bin/sh
# Runs after every job of a self-hosted runner on Linux or macOS, which the runner's .env names in
# ACTIONS_RUNNER_HOOK_JOB_COMPLETED. It deletes what no later job opens, then the oldest tool
# versions while the runner's folder is over RUNNER_DISK_MB (3000 unless the .env sets it). A
# runner takes one job at a time, so nothing of its own folder is in use meanwhile.

# The runner starts this with `bash -e`, where one failed delete would end it and fail the job.
set +e
set -u

limit_mb="${RUNNER_DISK_MB:-3000}"
# RUNNER_WORKSPACE is <runner>/_work/<repo>. A folder without a registration is no runner's.
work=$(cd "${RUNNER_WORKSPACE:-/nonexistent}/.." 2>/dev/null && pwd -P) || exit 0
runner=$(dirname "$work")
[ -f "$runner/.runner" ] || exit 0

# The next job deletes the downloaded actions and fetches its own.
rm -rf "$work/_actions"

# The runner keeps its logs for a month.
find "$runner/_diag" -maxdepth 1 -type f -name '*.log' -mmin +1440 -exec rm -f {} + 2>/dev/null

# Claude Code keeps the sessions of a folder under its path, with a dash for every other character.
# Only those of this runner's work folder go: the account may be a person's own.
sessions="${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}/projects"
own=$(printf '%s' "$work" | sed 's/[^A-Za-z0-9]/-/g')
for folder in "$sessions/$own"-*; do
  [ -d "$folder" ] || continue
  find "$folder" -type f -mmin +1440 -exec rm -f {} + 2>/dev/null
  find "$folder" -depth -type d -empty -exec rmdir {} \; 2>/dev/null
done

used_mb() {
  du -sk "$runner" 2>/dev/null | awk '{ print int($1 / 1024) }'
}

# A tool version is <tool>/<version>; a job that needs a deleted one downloads it again.
ls -1dtr "$work"/_tool/*/*/ 2>/dev/null | while IFS= read -r version; do
  [ "$(used_mb)" -gt "$limit_mb" ] || break
  rm -rf "$version"
done

left=$(used_mb)
if [ "${left:-0}" -gt "$limit_mb" ]; then
  echo "This runner holds $left MB after the clean-up, over its limit of $limit_mb MB (RUNNER_DISK_MB in its .env)."
fi
exit 0
