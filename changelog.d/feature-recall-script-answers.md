### Fixed

- **`compact-handoff` 1.1.1 finds what a tool answered when a script ran it.** Its `recall` tool read only the usual place for a tool's answer, which Claude Code leaves empty for a tool run from inside a script, so those answers could not be found after a compaction.
