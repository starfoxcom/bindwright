### Added

- **Local runners can start and stop by themselves.** Add `"onDemand": true` to a set in `~/.claude/mods-data/runners/runners.json` that has a `repo`, a `start` and a `stop`, and the `runners` mod (1.6.0) starts it when one of its repos has a queued or running workflow run and a runner of it is offline. It stops the set after 10 minutes with no such run and no job, so idle runners hold no memory. Stop on the row keeps the set off until you press Start, and a script can do the same with a file beside the list, such as `my-game.hold`: the set does not start by itself while the file exists. A set with a repo that lists no runners, as with an organization's, starts by itself but is not stopped. It works only while a Claude Code session is open, and any run counts, also one on GitHub's own machines. `/bindwright:local-runners` offers it.

### Fixed

- **The runners row no longer counts runs that GitHub left queued for good.** The `runners` mod (1.6.0) leaves out a run that has been queued for 48 hours or more, and counts the newest 100.
