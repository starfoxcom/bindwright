### Added

- **The runners row names the project each runner set serves (runners mod 1.4.0).** A row now reads `runners on (my-game)`, so a session of an unrelated project can tell what the runners are for. One entry can serve several repos: give `repo` a list in `runners.json`, or `/runners add ci Runner.Listener me/my-game,me/tools`, and the row names each and counts online, busy and queued runners and the next scheduled run across all of them.
