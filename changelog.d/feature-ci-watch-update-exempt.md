### Fixed

- **ci-watch 1.16.6 asks for no web lookups on three more update steps.** Landing a Bindwright update no longer waits for research when the release moved one of its files, when the `claude-code-review.yml` pull request goes before the rest of the update with the release's own text, or when a push to the open update only fills cells of the credential inventory that were blank or said "not known yet". Any other change in those pull requests still asks for it.
