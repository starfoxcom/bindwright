### Fixed

- **The tool-rules guard finds an inline `node` script in two more commands.** It let through a script whose backslashes Bash changes after a quoted `node` with an option behind it, as in `echo 'run node -x';node -e "..."`, and after an option joined to a quoted value with a space in it, as in `node --title="my app" -e "..."`. It also refused `node -v;echo -e "..."`, where the text belongs to `echo`. A value written as its own word, as in `node --title "my app" -e "..."`, is still not seen.
