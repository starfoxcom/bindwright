### Added

- **The runners row names each runner.** The `runners` mod (1.5.0) shows every local runner with its state, in order, such as `my-game on · linux-1 busy · linux-2 idle · win offline`, instead of a count of how many are online. With one set per project, each project gets a row of its own with its own Start and Stop.

### Fixed

- **Stopping one project's runners no longer stops another's.** The example in the `runners` mod and the steps of `/bindwright:local-runners` used `wsl --shutdown`, which ends the runners of every project on the computer, in the middle of their jobs. They now stop a project's own services. If your Stop command in `~/.claude/mods-data/runners/runners.json` holds `wsl --shutdown`, replace it with the one in the example.
- **A project whose runners are off shows as off while WSL runs for another one.** A set that lists only `vmmemWSL` now goes by what GitHub reports.
- **A WSL disk that several sets share shows once.** The last of them carries it, as `shared disk`.
