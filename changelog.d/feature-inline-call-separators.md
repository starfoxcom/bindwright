### Fixed

- **The tool-rules guard reads each command of a line by itself when it looks for an inline `node` script.** It let through a script whose backslashes Bash changes when `node` stood in quotes right before the call, as in `echo 'run node -x';node -e "..."`, or when an option had a quoted value with a space in it, as in `node --title="my app" -e "..."`. It also refused `node -v;echo -e "..."`, where the text belongs to `echo`. All three now come out right.
