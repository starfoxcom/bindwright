#!/bin/bash
# Watches the running services of a repo's GitHub runners and prints "<runners> <most with a job at once>
# <most of one> <most of all> <largest folder>", the last three in bytes.
# Usage: runners-measure.sh <owner>/<repo> <whole minutes>
#
# Memory is what the processes hold and what was swapped out. The kernel gives file cache back when
# memory runs short, and a service's own memory.peak counts that cache too, so it is not read.
repo=$1
end=$((SECONDS + $2 * 60))
busy=0 one=0 all=0 disk=0 groups=() folders=()

for unit in $(systemctl list-units --plain --no-legend 'actions.runner.*' | cut -d' ' -f1); do
  folder=$(systemctl show -p WorkingDirectory --value "$unit")
  grep -qiF "\"https://github.com/$repo\"" "$folder/.runner" 2>/dev/null || continue
  groups+=("/sys/fs/cgroup$(systemctl show -p ControlGroup --value "$unit")")
  folders+=("$folder")
done

while [ "${#groups[@]}" -gt 0 ] && [ "$SECONDS" -lt "$end" ]; do
  sum=0 jobs=0
  for group in "${groups[@]}"; do
    held=$(cat "$group/memory.stat" "$group/memory.swap.current" 2>/dev/null |
      awk '$1 == "anon" || $1 == "shmem" || NF == 1 { total += $NF } END { printf "%.0f", total }')
    sum=$((sum + held))
    # A runner starts one Runner.Worker for each job.
    sed 's|.*|/proc/&/comm|' "$group/cgroup.procs" | xargs cat 2>/dev/null |
      grep -qx Runner.Worker && jobs=$((jobs + 1))
    [ "$held" -gt "$one" ] && one=$held
  done
  [ "$sum" -gt "$all" ] && all=$sum
  [ "$jobs" -gt "$busy" ] && busy=$jobs
  sleep 2
done

for folder in "${folders[@]}"; do
  size=$(du -sxB1 "$folder" 2>/dev/null | cut -f1)
  [ "${size:-0}" -gt "$disk" ] && disk=$size
done
echo "${#groups[@]} $busy $one $all $disk"
