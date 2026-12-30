### Fixed

- **ci-watch lets a corrected pin through when it is pushed from another folder (ci-watch 1.16.9).** Correcting the release a plugin marketplace's open PR points at, with a push such as `git -C <marketplace folder> push origin <branch>`, was held until five web lookups were made, though the PR itself opens without any. The mod now reads that branch in its own folder, so a push from there that only lands what a Bindwright update wrote passes too. A push that adds any other change, names no branch or deletes one still waits.
