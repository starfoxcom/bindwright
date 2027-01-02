### Fixed

- **The release rule no longer names a review check in projects that have none.** It said that any workflow change made on a feature branch fails the review check, which is true only where the AI review runs in CI, and there only for a change to the review workflow itself. Each project now gets the reasons that hold for it. Own docs to check: `fails the review check`, `will fail that check`.
