### Changed

- **The tool-rules guard notes only writes into `/tmp` and `C:/tmp`.** Its row on scratch files in a fixed folder also noted commands that list, read, search or delete there, and folders made by `mktemp`, so its log could not show whether the row is right. Now it notes a redirect, `mkdir`, `tee`, and `cp` or `mv` with the target there. The row still only notes and refuses nothing.
