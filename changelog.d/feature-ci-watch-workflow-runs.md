### Added

- **ci-watch watches a workflow run as well as a pull request (#1845).** A release build, a `gh workflow run` dispatch or a `gh run rerun` now wakes the session once when the run finishes, with its conclusion and the jobs that failed, or once when it is still running past the watch's time limit, so no session falls back to polling a run in the shell. `gh release create`, a dispatch that prints its run's link and `gh run rerun` start the watch by themselves, and the `watch` tool takes a run id for any other run (ci-watch 1.16.0).
