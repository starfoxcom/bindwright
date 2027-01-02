### Added

- **Closing a session finds the branches that pull requests closed unmerged left on GitHub** (`skill-check` 1.4.0 checks the step ran). GitHub deletes a branch by itself only when its pull request merges, so the branch of one closed without merging stayed until someone removed it by hand. `/close-session` now runs `.github/scripts/leftover_branches.py`, which prints a delete command for a branch only when your account opened every pull request from it, each was closed unmerged, and nothing was pushed to it since. It names a branch it is not sure about, such as one that looks long-lived, with the reason it stays. The command deletes the branch only while it still sits at the commit that was checked, and the session runs it itself, so your own deny rules still hold. `/bindwright:update` names a rule or workflow of the project's own that does this job and leaves it in place, so you can take it out once the new step has deleted a branch there.

### Changed

- **Every project on GitHub is told to delete the work branch of a pull request it closes unmerged.** The step lived only in `review-tiers.md`, which a project without AI reviews never gets. It is now in `git.md` too, which also says never to delete a long-lived branch that way. `review-tiers.md` and the `ci-watch` message at the 10th red round now say so as well. Own docs to check: `lives in this repo rather than a fork`.

### Fixed

- **A branch delete that names the commit it expects is not held while a pull request waits for research** (`ci-watch` 1.16.12). The mod could not read `git push --force-with-lease=<branch>:<commit> origin --delete <branch>`, so it counted it as new work on the pull request.
