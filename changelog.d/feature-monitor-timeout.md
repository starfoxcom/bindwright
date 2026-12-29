### Fixed

- **The CI watching doc asks for a wait the tool allows.** Without the `ci-watch` mod, `docs/ci-watching.md` asked for a one-hour monitor, which Claude Code cuts to 30 minutes, so a long check looked stuck. It now names 30 minutes, says to start the monitor again while checks are pending, and calls a check stuck after an hour. Own docs to check: `timeout one hour`, `timeout_ms`, `3600000`.
