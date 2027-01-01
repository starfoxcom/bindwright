### Changed

- **The usage-guard mod's list of stop commands says to stop only the project's own runners** (`usage-guard` 1.4.3). A command such as `wsl --shutdown` in `STOP_COMMANDS` ends the runners of every project on the computer, in the middle of their jobs. The list now says so, and how to keep runners off that the `runners` mod starts on demand. If your list holds such a command, change it to stop each of the project's runners by its own service.
