### Fixed

- **The release rule no longer names a review check in projects that have none.** It said that any workflow change made on a feature branch fails the review check, which is not so, and projects without the AI review read it too. Now only a project whose AI review runs in CI reads what a changed review workflow does to its review, and a project that runs no GitHub Actions no longer gets the part about workflow files at all, in the release rule or the Git rule. Own docs to check: `fails the review check`, `will fail that check`.
