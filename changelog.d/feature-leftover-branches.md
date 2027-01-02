### Added

- **Closing a session finds the branches that pull requests closed unmerged left on GitHub** (`skill-check` 1.4.0 checks the step ran). GitHub deletes a branch by itself only when its pull request merges, so the branch of one closed without merging stayed until someone removed it by hand. `/close-session` now runs `.github/scripts/leftover_branches.py`, which lists those branches and the command that deletes each safe one. It lists a branch only when every pull request from it was closed unmerged. Of those, it offers no delete for one pushed to after the close, one that other pull requests targeted, another person's, one under a branch rule, one that more than 20 pull requests came from, one with a name that long-lived branches have, such as `staging` or `release/2.x`, or one whose name holds more than letters, digits and `. _ / -`. The command deletes a branch only while it still sits at the commit that was checked, and the session runs it itself, so a project's own deny rules still hold. `/bindwright:update` names a rule or workflow of the project's own that did this job, and offers to take it out.

### Changed

- **Every project on GitHub is told to delete the work branch of a pull request it closes unmerged.** The step lived only in `review-tiers.md`, which a project without AI reviews never gets. It is now in `git.md` too, which also says never to delete a long-lived branch that way. `review-tiers.md` and the `ci-watch` message at the 10th red round now say so as well.

### Fixed

- **A branch delete that names the commit it expects is not held while a pull request waits for research** (`ci-watch` 1.16.12). The mod could not read `git push --force-with-lease=<branch>:<commit> origin --delete <branch>`, so it counted it as new work on the pull request.
