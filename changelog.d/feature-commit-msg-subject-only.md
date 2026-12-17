### Fixed

- **The commit message check reads only the subject line, and lets git's own messages through.** It used to test every line of the message, so git's merge and revert messages were refused, which left a `git merge origin/develop` half done, and a bad subject passed whenever a later line looked right. All four hook managers now check the first line that is not a git comment, and accept git's `Merge`, `Revert`, `Reapply`, `fixup!`, `squash!` and `amend!` subjects.
