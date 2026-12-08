### Fixed

- **A Bindwright update PR that also fixes the project's own docs no longer waits for five web lookups.** The update asks the session to correct docs that describe what the release changed, such as a script's behaviour or a workflow pin, before the first push, but any file the release did not write made the PR wait for research. Now a Markdown file edited in place rides along in the update PR without the lookups; a new, renamed or removed Markdown file, any other kind of file, and a PR that is not an update still wait (ci-watch 1.13.5, #1801).
