### Added

- **`/bindwright:local-runners` measures what your jobs really use.** It offers to watch the repo's Linux runners while the heaviest workflow runs, also inside WSL, and keeps the most memory one of them held and the disk its folder and the jobs took. Jobs that use containers cannot be measured. The next time it works out how many runners fit, it goes by that instead of a fixed guess.

### Changed

- **`/bindwright:local-runners` counts one repo's runners against 8 GB of RAM together,** which leaves some for a second repo's runners on a computer with enough of it. One runner is always allowed when the computer has room, also when its job needs more. Until your jobs are measured, a runner is budgeted 14 GB of disk instead of 20, which is what GitHub's own machines give a job. On a computer with a lot of memory it can now recommend fewer runners than before, and it says when that share is the reason. Runners you already have stay as they are.
