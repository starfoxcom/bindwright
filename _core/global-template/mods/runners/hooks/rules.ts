// The machine's local CI runners. It ships empty, so the band stays hidden until you add your own,
// here or as a JSON array of the same entries in
// ~/.claude/mods-data/runners/runners.json (read at session start, after this list). Each entry:
//   label      what the band calls it
//   processes  process names that all run while the runners are up (tasklist on Windows, pgrep -f
//              elsewhere). Another project's runners can have the same names, so a set is off when
//              GitHub lists runners for every `repo` of it and none is online, except for two minutes
//              after a Start that worked. After a Start that failed, it stays off until one is
//              online, unless GitHub lists no runner for any of its repos. In every other case the
//              processes decide alone
//   repo       'owner/name', or a list of them, whose runners are shown by name and state, with the
//              queued runs and scheduled workflows summed across the list (needs `gh`); optional
//              Schedules are read from each repo's default branch, the one cron runs.
//   start      the command (argv) the Start button runs; optional, no button without it. It must
//              launch the runners and return (a script that starts them in the background, as
//              below): the button waits for it, up to 30 s, and a command still running then is cut off
//   stop       the commands (argv each, run in order) the Stop button runs; optional
//   onDemand   optional: with `true`, the set starts and stops by itself, and needs `repo`, `start`,
//              `stop` and a label that can be a file's name (none of < > : " / \ | ? *). It starts when one
//              of its repos has a queued or running workflow run and a runner of it is offline, and again 10
//              minutes later at the soonest. It stops once its repos have had no such run and it has run no
//              job for 10 minutes. Runs older than 48 hours count as none, and runs on GitHub's own machines
//              count too. List every repo the runners serve. A set with a repo that lists no runners on
//              GitHub, as with an organization's runners, starts by itself but does not stop, since nothing
//              tells whether a job runs.
//              The set never starts by itself while a file named after its label lies beside runners.json,
//              such as `my-game.hold`, whatever is in it. Stop on the row writes that file and Start removes
//              it, and a script of yours can do both too. Start and stop commands must do nothing when there
//              is nothing to do, since two sessions can run one at the same moment. Only an open Claude Code
//              session checks, and GitHub removes a runner that has not connected for 14 days.
//   wsl        optional: the WSL distro the runners live in, and the path of its virtual disk file
//              (ext4.vhdx). The band then shows the disk's size against the data inside it, once when
//              several entries name the same disk.
//
// List one entry per project, each with commands that reach only its own runners. `wsl --shutdown`,
// `wsl --terminate` and a stop by program name end every other project's runners too.
//
// Example, two GitHub Actions self-hosted runners in WSL, as services. `svc.sh` is in each runner's folder
// and stops that runner's service alone:
//   {
//     label: 'my-game',
//     processes: ['vmmemWSL'],
//     repo: 'me/my-game',
//     start: ['wscript.exe', 'C:/Users/me/start-runners.vbs'],
//     stop: [
//       ['wsl', '-d', 'Ubuntu', '-u', 'root', '--cd', '/opt/actions-runner-1', '--exec', './svc.sh', 'stop'],
//       ['wsl', '-d', 'Ubuntu', '-u', 'root', '--cd', '/opt/actions-runner-2', '--exec', './svc.sh', 'stop'],
//     ],
//     wsl: { distro: 'Ubuntu', disk: 'C:/Users/me/AppData/Local/wsl/{id}/ext4.vhdx' },
//   },
// The start script runs `./svc.sh start` in each runner's folder: booting WSL brings a service back only
// when WSL was off, and another project can keep it up.
//
// A runner on Windows itself adds 'Runner.Listener' to `processes`. Installed as a service, it stops with
// `Stop-Service` and the exact name in its folder's `.service` file, which needs an administrator's rights,
// and ending its process is no stop: the service starts it again. One started by a script has no service,
// and stops by its own folder in PowerShell:
//   Get-Process Runner.Listener | Where-Object Path -like 'C:\actions-runner\*' | Stop-Process

export type Runner = {
  label: string
  processes: string[]
  repo?: string | string[]
  start?: string[]
  stop?: string[][]
  onDemand?: boolean
  wsl?: { distro: string; disk: string }
}

export const RUNNERS: Runner[] = []
