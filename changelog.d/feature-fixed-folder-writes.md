### Fixed

- **The tool-rules guard no longer notes commands that only read `/tmp` or `C:/tmp`.** Its row on scratch files in a fixed folder also noted commands that list, read, search or delete there, and folders made by `mktemp`, so its log could not show whether the row is right. Now it notes a redirect, `mkdir`, `tee`, and `cp` or `mv` with the target as the last path. Any other write there, such as `touch`, `curl -o` or PowerShell's `Set-Content`, and a path in quotes or in a variable, is no longer noted. The row still only notes and refuses nothing.
