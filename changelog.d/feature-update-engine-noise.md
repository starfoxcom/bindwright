### Fixed

- **A second update on Windows no longer marks `.bindwright/pristine.json` as changed.** The update rewrote the file with other line endings even when nothing in it had changed, so git listed it with an empty diff and could refuse to switch branches.
- **An update no longer asks about a mod that is already current.** A mod at the shipped version whose files all match was offered as an update again in every project, only because old files the package no longer ships sat beside them. When a mod's shipped files did change under the same version number, the question says so instead of naming that version twice.
