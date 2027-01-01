#!/bin/bash
# One read-only copy of GitHub's runner program for every runner on this computer, and one memory limit for
# the runners of a repo together. For Linux with systemd and cgroup v2, WSL included; run it as root, from a
# place only root can write. Not for a runner that takes jobs with a `container:`: Docker mounts the runner's
# externals folder into those, and outside the runner's own service that folder is empty.
#
#   runner-share.sh update
#       fetch the newest release when it is not the copy in use
#   runner-share.sh attach <owner>/<repo> <MB> <folder>...
#       the repo's runners in these folders use the copy, and together hold at most that much memory
#   runner-share.sh detach <folder>...
#       give them a copy of their own again, with no limit; one registered with --disableupdate never updates it
#
# attach also sets up the daily update, since a runner on a read-only copy cannot replace its program itself
# and GitHub gives no job to one that is a month behind. Accounts, registrations and work folders stay each
# runner's own.
set -euo pipefail
# A failure inside $( ) stops the script too.
shopt -s inherit_errexit
# The runners' accounts read what this writes, also when root's own files are closed to others.
umask 022

# Everything lives under this folder; only the tests set one.
root="${RUNNER_SHARE_ROOT:-}"
store="$root/opt/ci-runner"
units="$root/etc/systemd/system"
drop_in="shared-program.conf"

fail() {
  echo "runner-share: $*" >&2
  exit 1
}

# The service of the runner in a folder, by the folder systemd starts it in. The folder's own files name it
# too, but its jobs can write those.
unit_of() {
  local folder unit
  folder=$(realpath -e "$1") || fail "$1 is not there"
  # systemd splits the paths it mounts at a space or a colon.
  [[ "$folder" =~ ^[A-Za-z0-9/._-]+$ ]] || fail "$folder has a character a mount cannot take"
  for unit in $(systemctl list-unit-files --no-legend --plain 'actions.runner.*' | cut -d' ' -f1); do
    if [ "$(systemctl show -p WorkingDirectory --value "$unit")" = "$folder" ]; then
      echo "$unit"
      return
    fi
  done
  fail "no runner service starts in $folder"
}

stopped_unit_of() {
  local unit state
  unit=$(unit_of "$1")
  # By the state it names: a question that fails names none, and ends in a failure as a stopped service does.
  state=$(systemctl is-active "$unit") || true
  [[ "$state" =~ ^(inactive|failed)$ ]] ||
    fail "$unit is ${state:-in no state systemd told}; stop it once it has no job, then run this again"
  echo "$unit"
}

# The newest release's version and the SHA-256 GitHub gives for its archive, on one line.
newest_release() {
  local arch=$1
  curl -fsSL --proto '=https' https://api.github.com/repos/actions/runner/releases/latest | awk -F'"' -v arch="$arch" '
    $2 == "tag_name" { version = substr($4, 2) }
    $2 == "name" { is_ours = $4 ~ ("^actions-runner-linux-" arch "-[0-9.]+[.]tar[.]gz$") }
    $2 == "digest" && is_ours { sum = $4; sub(/^sha256:/, "", sum) }
    END { print version, sum }'
}

# Succeeds only when the mounts on standard input were read and this version of the copy is not among them, so a
# failure never passes for a copy that is free.
is_unmounted() {
  awk -v at="/$1/bin" 'substr($4, length($4) - length(at) + 1) == at { found = 1 } END { exit found || !NR }'
}

# Whether a runner's service is known to run without this version of the copy.
runs_without() {
  local pid
  pid=$(systemctl show -p MainPID --value "$1") || return 1
  is_unmounted "$2" 2>/dev/null < "$root/proc/$pid/mountinfo"
}

# One whose processes cannot be listed may have a job. bash goes on after a failure in here, since this is asked
# as a condition, so each answer is checked. Without its group, the list read would be the root group's, which
# holds none of the runner's processes, so a busy runner would look idle.
has_job() {
  local group pids pid
  group=$(systemctl show -p ControlGroup --value "$1") && [ -n "$group" ] || return 0
  pids=$(cat "$root/sys/fs/cgroup$group/cgroup.procs" 2>/dev/null) && [ -n "$pids" ] || return 0
  for pid in $pids; do
    [ "$(cat "$root/proc/$pid/comm" 2>/dev/null)" != Runner.Worker ] || return 0
  done
  return 1
}

# For an update and for detach: one that moves the copy while the other takes files from it would leave a runner
# with files of two versions.
take_lock() {
  exec 9> "$store/.lock"
  flock -n 9 || fail "an update or a detach runs; run this again once it is done"
}

attached_units() {
  local file
  for file in "$units"/actions.runner.*.service.d/"$drop_in"; do
    [ ! -e "$file" ] || basename "$(dirname "$file")" .d
  done
}

update() {
  local arch version sum temp archive unit old mounts
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) fail "no runner for $(uname -m) here" ;;
  esac
  read -r version sum < <(newest_release "$arch") || true
  [[ "${version:-}" =~ ^[0-9]+(\.[0-9]+)+$ && "${sum:-}" =~ ^[0-9a-f]{64}$ ]] || fail "could not read the newest release"
  mkdir -p "$store"
  take_lock
  # An update that was killed, or cut off with the computer, never came to its own clean-up.
  rm -rf "$store"/.new.*
  if [ ! -d "$store/$version" ]; then
    temp=$(mktemp -d "$store/.new.XXXXXX")
    # shellcheck disable=SC2064
    trap "rm -rf '$temp'" EXIT
    archive="actions-runner-linux-$arch-$version.tar.gz"
    curl -fsSL --proto '=https' -o "$temp/$archive" \
      "https://github.com/actions/runner/releases/download/v$version/$archive"
    echo "$sum  $temp/$archive" | sha256sum --check --quiet || fail "$archive does not match GitHub's checksum"
    mkdir "$temp/program"
    tar -xzf "$temp/$archive" -C "$temp/program" --no-same-owner ./bin ./externals
    chmod -R a+rX,go-w "$temp/program"
    # On disk before it has its name: a power cut could otherwise leave empty files in a copy that looks whole.
    sync -f "$temp/program"
    mv "$temp/program" "$store/$version"
  fi
  ln -sfn "$version" "$store/.next"
  mv -T "$store/.next" "$store/current"
  # A runner takes the new copy at its next start. One without a job is started again now; a busy one waits
  # for the next day's update, or for whoever stops it.
  for unit in $(attached_units); do
    systemctl is-active --quiet "$unit" || continue
    runs_without "$unit" "$version" || continue
    if has_job "$unit"; then
      echo "$unit has a job, or could not be asked, so it takes $version at a later update."
    else
      # Only if it still runs: whoever stopped it meanwhile wants it off.
      systemctl try-restart "$unit"
    fi
  done
  # An old copy goes once no process has it mounted, whichever service that is in. A process that ends
  # meanwhile fails the read of its own list only, and has nothing mounted any more.
  mounts=$(cat "$root"/proc/[0-9]*/mountinfo 2>/dev/null) || true
  [ -n "$mounts" ] || fail "could not read what is mounted, so every old copy stays"
  for old in "$store"/[0-9]*; do
    [ "$old" != "$store/$version" ] || continue
    is_unmounted "${old##*/}" <<< "$mounts" || continue
    # Renamed first, so a delete that is cut off leaves nothing that a later update would take for a whole copy.
    mv -T "$old" "$store/.new.${old##*/}"
    rm -rf "$store/.new.${old##*/}"
  done
  echo "The shared runner program is $version."
}

# Empties the places of a runner's program, as the runner's own account, since its jobs could have put a link
# there. A runner that updated itself has links there too, to bin.<version> and externals.<version> beside them.
clear_program() {
  local owner=$1 folder=$2
  as_owner "$owner" rm -rf "$folder/bin" "$folder/externals" "$folder"/bin.* "$folder"/externals.*
  as_owner "$owner" mkdir "$folder/bin" "$folder/externals"
}

# From a folder every account can enter, since the one root called this from may be closed to this account.
as_owner() {
  (cd / && runuser -u "$1" -- "${@:2}")
}

daily_update() {
  cat > "$units/ci-runner-update.service" <<UNIT
[Unit]
Description=Keep the shared GitHub runner program up to date
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/bash "$(realpath "$0")" update
UNIT
  cat > "$units/ci-runner-update.timer" <<'UNIT'
[Unit]
Description=Keep the shared GitHub runner program up to date

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
UNIT
}

attach() {
  local name=$1 limit_mb=$2 slice folder unit owner
  shift 2
  [[ "$limit_mb" =~ ^[1-9][0-9]*$ ]] || fail "the limit is a whole number of MB, not $limit_mb"
  [[ "$name" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9._-]+$ ]] || fail "the repo is <owner>/<repo>, not $name"
  # Without cgroup v2 nothing shows here which processes a runner has, and some kernels start with its memory
  # controller off, where a limit does nothing.
  [[ " $(cat "$root/sys/fs/cgroup/cgroup.controllers" 2>/dev/null) " == *" memory "* ]] ||
    fail "this needs cgroup v2 with its memory controller, which this system does not have on"
  [ -d "$store/current/bin" ] || fail "no shared program yet; run update first"
  for folder in "$@"; do stopped_unit_of "$folder" > /dev/null; done
  # A dash in a slice's name puts it inside another one: the repo's goes inside its owner's, and its own dashes
  # become colons, which no repo's name has, so no two repos get one slice. No swap, or a job at the limit would
  # fill the computer's before the kernel ends it.
  slice="runners-$(tr -- '-/' ':-' <<< "$name").slice"
  printf '[Slice]\nMemoryMax=%sM\nMemorySwapMax=0\n' "$limit_mb" > "$units/$slice"
  for folder in "$@"; do
    unit=$(stopped_unit_of "$folder")
    folder=$(realpath -e "$folder")
    mkdir -p "$units/$unit.d"
    # Without OOMPolicy, a job that hits the limit would take its runner off with it. The start script in the
    # runner's folder is a copy from the day its service was installed, which names that release's Node folder,
    # so the service runs the one of the shared copy, which an update replaces with the rest.
    cat > "$units/$unit.d/$drop_in" <<UNIT
[Service]
Slice=$slice
OOMPolicy=continue
ExecStart=
ExecStart=/bin/bash $store/current/bin/runsvc.sh
BindReadOnlyPaths=$store/current/bin:$folder/bin
BindReadOnlyPaths=$store/current/externals:$folder/externals
UNIT
  done
  daily_update
  systemctl daemon-reload
  systemctl enable --now --quiet ci-runner-update.timer
  # Only now that every runner gets the copy at its next start. The two folders stay, as the places it is
  # mounted on.
  for folder in "$@"; do
    unit=$(stopped_unit_of "$folder")
    owner=$(systemctl show -p User --value "$unit")
    clear_program "$owner" "$(realpath -e "$folder")"
    echo "$unit uses the shared program, in $slice, and is stopped. Start it with: systemctl start $unit"
  done
}

detach() {
  local folder unit owner
  take_lock
  for folder in "$@"; do
    unit=$(stopped_unit_of "$folder")
    folder=$(realpath -e "$folder")
    [ -e "$units/$unit.d/$drop_in" ] || fail "$unit does not use the shared program"
    owner=$(systemctl show -p User --value "$unit")
    clear_program "$owner" "$folder"
    as_owner "$owner" cp -R "$store/current/bin" "$store/current/externals" "$folder/"
    as_owner "$owner" chmod -R u+w "$folder/bin" "$folder/externals"
    # The service starts with this one again, and the folder's may name the Node folder of an older release. The
    # runner's own updates replace it too. install removes what is there first, so it writes through no link.
    as_owner "$owner" install -T -m 755 "$store/current/bin/runsvc.sh" "$folder/runsvc.sh"
    rm "$units/$unit.d/$drop_in"
    systemctl daemon-reload
    echo "$unit has a program of its own again. One registered with --disableupdate never updates, and GitHub" \
      "gives no job to a runner a month behind, so to keep it, remove it and register it again without that."
  done
}

command=${1:-}
[ $# -eq 0 ] || shift
case "$command" in
  update) update ;;
  attach) [ $# -ge 3 ] || fail "attach <owner>/<repo> <MB> <folder>..."; attach "$@" ;;
  detach) [ $# -ge 1 ] || fail "detach <folder>..."; detach "$@" ;;
  *) fail "update, attach or detach" ;;
esac
