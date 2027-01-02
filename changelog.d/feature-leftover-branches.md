### Added

- **Closing a session finds the branches that pull requests closed unmerged left on GitHub** (`skill-check` 1.4.0 checks the step ran). GitHub deletes a branch by itself only when its pull request merges, so the branch of one closed without merging stayed until someone removed it by hand. `/close-session` now runs `.github/scripts/leftover_branches.py`, which lists a branch only when every pull request from it was closed unmerged, and prints the command that deletes each safe one. It names the others with the reason they stay: a push after the close, a pull request that another account opened from it or that targeted it, a branch rule that protects it, a name that long-lived branches have, such as `staging` or `release/2.x`, or a name that holds more than letters, digits and `. _ / -`. A rule written for every branch counts only when it refuses deletes or asks for pull requests. The command deletes a branch only while it still sits at the commit that was checked, and the session runs it itself, so a project's own deny rules still hold. `/bindwright:update` names a rule or workflow of the project's own that did this job, and offers to take it out when the new step can do the job there.

### Changed

- **Every project on GitHub is told to delete the work branch of a pull request it closes unmerged.** The step lived only in `review-tiers.md`, which a project without AI reviews never gets. It is now in `git.md` too, which also says never to delete a long-lived branch that way. `review-tiers.md` and the `ci-watch` message at the 10th red round now say so as well.

### Fixed

- **A branch delete that names the commit it expects is not held while a pull request waits for research** (`ci-watch` 1.16.12). The mod could not read `git push --force-with-lease=<branch>:<commit> origin --delete <branch>`, so it counted it as new work on the pull request.
