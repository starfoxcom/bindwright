### Fixed

- **The tool-rules guard sees an inline script right after a quoted mention of `node`.** In `echo 'run node -x';node -e "..."`, the guard read the mention and the real call as one command, so it let through a script whose backslashes Bash changes. It now looks for calls outside quoted text only, so it checks the real one.
