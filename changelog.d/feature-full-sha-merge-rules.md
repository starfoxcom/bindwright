### Fixed

- The merge rules for a PR reviewed locally, and for a gate repair, now say `--match-head-commit` needs the full 40-character SHA that `git rev-parse HEAD` prints. gh refuses a short one, so the first merge failed before the session retried with the full SHA.
