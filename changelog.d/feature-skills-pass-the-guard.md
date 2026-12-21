### Fixed

- **`/bindwright:update` no longer asks for a command Bindwright's own guard refuses.** To move an open workflow pull request to a newer release, the skill first put each file back with a form of `git checkout` that the tool-rules guard stops. That step is gone, since the update already recognizes a file that still holds an earlier release's text. The command it gives for reading the last commit's bind record is no longer refused in Git Bash either. A test runs every command the skills and templates quote through the guard, so the next one fails before a release.
