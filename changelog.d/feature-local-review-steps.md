### Fixed

- **A held review workflow's PR gets through its two local reviews more easily.** In the last update round such a PR was blocked over a commit with only a title, and one reviewer read the whole PR description, which it is not meant to see. `/bindwright:update` now says what that commit lists and what to do when a review blocks the PR over its message, and `review-workflow.md` says to keep the reviewers off the description.
- **Local reviewers no longer have to delete their scratch folder.** The project's own deny rules could refuse that delete, so the reviewer spent turns on it. The folder now stays until Claude Code clears the session's scratchpad. This covers `review-workflow.md` and `local-review.md`.
- **Reading an update's changes no longer prints whole files.** The command `/bindwright:update` suggests at the end leaves out the update's own record, which holds the full text of each file on one line.
