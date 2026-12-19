### Fixed

- **An update that adds a file opens its pull request without a research round when the file holds the release's text (ci-watch 1.16.3, #2044).** When an update adds a file the base's bind record does not name yet, such as a new hook, ci-watch now checks it against the text the update's own bind record keeps for it, and when the two match it treats the file like the rest of the update, so the pull request opens at once instead of asking for five web lookups first. An added file the project changed after the update wrote it still asks for them.
