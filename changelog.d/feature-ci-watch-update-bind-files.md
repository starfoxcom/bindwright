### Fixed

- **An update that saves a new answer opens its pull request without a research round (ci-watch 1.16.1, #1946).** When an update also changes the project's saved answers or its list of owned files, as keeping no changelog does, ci-watch now treats those two files like the rest of the update, so the pull request opens at once instead of asking for five web lookups first. A file the update adds under `.bindwright/` still asks for them.
