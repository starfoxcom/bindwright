### Changed

- **A PR closed without merging now loses its branch too (ci-watch 1.13.7, #1880).** GitHub deletes a branch by itself only when its PR merges, so every PR closed unmerged left its branch on the remote for good. The review rules for the 10th-red-round hard stop and for a PR dropped for good, and the ci-watch wake that asks for the hard stop, now say to close it with `gh pr close <n> --delete-branch`.
