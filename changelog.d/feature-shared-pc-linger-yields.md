### Fixed

- **A session running heavy commands back to back no longer keeps the shared PC from the line.** The seat still stays a minute after a heavy command ends for the same session's next one, but when another session waits, that next command goes to the back of the line and the waiting session gets the seat, as a renewed hold already does. The `pc` tool's description also says that a script run through a shell reads as light unless its command ends with `# shared-pc: heavy` (shared-pc 1.2.1, #1931).
