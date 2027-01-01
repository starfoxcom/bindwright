#!/bin/bash
# Watches the running services of a repo's GitHub runners and prints "<runners> <most with a job at once>
# <most of one> <most of all> <disk>", the last three in bytes, or "error: <why>" when it finds that part
# of it cannot be seen. An image build inside the Docker service goes unnoticed.
# Usage: runners-measure.sh <owner>/<repo> <whole minutes>
#
# Memory is what the processes hold and what was swapped out. The kernel gives file cache back when
# memory runs short, and a service's own memory.peak counts that cache too, so it is not read.
# Disk is the largest runner folder at the start and the most the disk filled up from there.
repo=$1
end=$((SECONDS + $2 * 60))
busy=0 one=0 all=0 disk=0 grown=0 groups=() folders=() filled=()

stop() {
  echo "error: $1"
  exit
}

used() {
  local shown
  shown=$(df --output=used -B1 "$1" 2>/dev/null) && echo "${shown##*$'\n'}"
}

containers() {
  find /sys/fs/cgroup -type d -regex '.*/\(docker\|libpod\)[-/][0-9a-f]+\(\.scope\)?' 2>/dev/null | sort
}

[ -e /sys/fs/cgroup/cgroup.controllers ] ||
  stop "this Linux keeps its memory figures in cgroup v1, and the watch reads v2"

known=$(containers)
for unit in $(systemctl list-units --state=running --plain --no-legend 'actions.runner.*' | cut -d' ' -f1); do
  folder=$(systemctl show -p WorkingDirectory --value "$unit")
  group=$(systemctl show -p ControlGroup --value "$unit")
  [ -n "$group" ] || continue
  [ -r "$folder/.runner" ] || stop "$folder cannot be read by this account"
  grep -qiF "\"https://github.com/$repo\"" "$folder/.runner" || continue
  [ -z "$(find "$folder" -xdev ! -type l ! -readable -print -quit 2>/dev/null)" ] ||
    stop "$folder cannot be read by this account"
  groups+=("/sys/fs/cgroup$group")
  folders+=("$folder")
  filled+=("$(used "$folder")")
  size=$(du -sxB1 "$folder" 2>/dev/null | cut -f1)
  [ "$size" -gt "$disk" ] && disk=$size
done

while [ "${#groups[@]}" -gt 0 ] && [ "$SECONDS" -lt "$end" ]; do
  sum=0 jobs=0
  for at in "${!groups[@]}"; do
    group=${groups[at]}
    figures=$(cat "$group/memory.stat" 2>/dev/null) && now=$(used "${folders[at]}") ||
      stop "${folders[at]} could not be measured to the end, as when its runner stops"
    # A system without swap has no such file.
    swap=$(cat "$group/memory.swap.current" 2>/dev/null || echo 0)
    held=$(printf '%s\n' "$figures" "$swap" |
      awk '$1 == "anon" || $1 == "shmem" || NF == 1 { total += $NF } END { printf "%.0f", total }')
    sum=$((sum + held))
    # A runner starts one Runner.Worker for each job.
    sed 's|.*|/proc/&/comm|' "$group/cgroup.procs" 2>/dev/null | xargs cat 2>/dev/null |
      grep -qx Runner.Worker && jobs=$((jobs + 1))
    [ "$held" -gt "$one" ] && one=$held
    more=$((now - filled[at]))
    [ "$more" -gt "$grown" ] && grown=$more
  done
  [ "$sum" -gt "$all" ] && all=$sum
  [ "$jobs" -gt "$busy" ] && busy=$jobs
  [ -z "$(comm -13 <(echo "$known") <(containers))" ] ||
    stop "a container started during the watch, and what it holds is not in a runner's figures"
  sleep 2
done

echo "${#groups[@]} $busy $one $all $((disk + grown))"
