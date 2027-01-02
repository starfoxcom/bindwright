### Added

- **Closing a session finds the branches that closed pull requests left on GitHub** (`skill-check` 1.4.0 checks the step ran). GitHub deletes a branch by itself only when its pull request merges, so the branch of one closed without merging stayed until someone removed it by hand. `/close-session` now runs `.github/scripts/leftover_branches.py`, which lists those branches and the command that deletes each safe one. It leaves alone a branch with an open pull request, one pushed to after its close, one that other pull requests targeted, a protected one, another person's, and one with no pull request. The command deletes a branch only while it still sits at the commit that was checked, and the session runs it itself, so a project's own deny rules still hold. `/bindwright:update` names a rule or workflow of the project's own that did this job, and offers to take it out.

### Changed

- **Every project on GitHub is told to delete the branch of a pull request it closes unmerged.** The step lived only in `review-tiers.md`, which a project without AI reviews never gets. It is now in `git.md` too.

### Fixed

- **A branch delete that names the commit it expects is not held while a pull request waits for research** (`ci-watch` 1.16.12). The mod could not read `git push --force-with-lease=<branch>:<commit> origin --delete <branch>`, so it counted it as new work on the pull request.
