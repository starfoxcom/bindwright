### Added

- **The runners row names each runner.** The `runners` mod (1.5.0) shows every local runner with its state, in order, such as `my-game on · linux-1 busy · linux-2 idle · win offline`, instead of a count of how many are online. With one set per project, each project gets a row of its own with its own Start and Stop.

### Fixed

- **The example Stop commands no longer stop another project's runners.** The example in the `runners` mod ran `wsl --shutdown` and ended every `Runner.Listener` process, which stops the runners of every project on the computer, in the middle of their jobs. It now stops each runner through the `svc.sh` in that runner's own folder, and `/bindwright:local-runners` says to keep each command to the repo's own runners. If your `stop` in `~/.claude/mods-data/runners/runners.json` holds `wsl --shutdown` or `Stop-Process -Name Runner.Listener`, replace both with one `svc.sh stop` per Linux runner, as the example shows, and `Stop-Service` with the name in the `.service` file of a Windows runner's folder.
- **A project whose runners are off shows as off while another project's run.** A set with a `repo` is now on only when its processes run on this computer and GitHub reports one of its runners online.
- **A WSL disk that several sets share shows once.** The last of them carries it, as `shared disk`, and it is read while the runners of any of them run.
