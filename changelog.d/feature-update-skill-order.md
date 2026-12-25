### Changed

- **`/bindwright:update` says in which order an update's pull requests merge.** When a release changes the review workflow, merging its pull request too early makes every other open one fail its review. The update now names the order that avoids it, the one case that takes another order, and when to cut each branch.
- **`/bindwright:update` settles blank cells in `docs/security-posture.md` once.** In a private repo it fills what the code shows, asks one question for the rest, and writes "not known yet" where you leave a cell open, so the next update does not ask again. In a copy your project owns it only names the blanks.
- **`/bindwright:update` looks for a test run your own rules tie to a review prompt.** When a release changes a prompt, it names that run before any pull request opens.

### Fixed

- **`/bindwright:update` says what to do when a review of a workflow pull request into `main` blocks on Bindwright's own text.** `main` still names the older release there, so the review cannot tell which text is Bindwright's.
