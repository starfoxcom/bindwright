### Fixed

- **The cloud stop checks leave out commands that cannot run on Linux.** Setup no longer puts a lint, type check or test command that runs only on Windows or macOS into `.claude/stop-checks.txt`, where a cloud session, which runs on Linux, would fail it on every turn; it leaves a comment saying why instead. Setup also lists any setup or code generation step the checks need before them, keeps the list within the hook's 30 minutes, and the project's `CLAUDE.md` now says a command added later goes in that file too.
