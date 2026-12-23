### Added

- **`/bindwright:docs-check` finds docs that no longer match the code.** It picks about 20 claims out of your docs and rules, reads the code behind each one, and lists the ones that are wrong or leave something out, with the line of code that shows it. It fixes them only on a yes.
- **`/bindwright:doctor` checks your workflows' secrets.** It names a secret the workflows use that your credential inventory lacks, and one a job needs that was never set. It reads names only, never values.

### Changed

- **`docs/security-posture.md` keeps only what gets used:** the list of accounts and tokens, and the list of downloads. Setup now fills in the names of the secrets your workflows use. In a public repo it gives you the rows to keep somewhere private instead.
- **`clean-code.md` and `testing.md` hold the parts of two guides worth keeping:** how to prove that a comment-only change left the code alone, and how to trim a test suite, slowest tests first.

### Removed

- **Three guide files in `docs/` that nobody opened.** `docs-audit.md` is now `/bindwright:docs-check`, and `comment-audit.md` and `test-audit.md` moved into the two rules above. An update lists your copies and asks before it deletes them.

### Fixed

- **The rule on slow commands no longer asks for a timeout the shell refuses.** It told the assistant to retry at 780 000 ms, but the default limit is 600 000. A longer command now runs in the background.
