### Fixed

- **A held-back workflow pull request that also edits a doc opens without a research round (ci-watch 1.16.2, #2005).** When an update holds a workflow file back for a later pull request and that pull request also edits a Markdown doc in place, such as one that names the check titles the new workflow writes, ci-watch now treats it like the rest of an update, so it opens at once instead of asking for five web lookups first. Every held file must still match the text the update held back, and a new Markdown file still asks for the lookups.
