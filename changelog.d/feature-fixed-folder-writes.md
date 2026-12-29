### Fixed

- **The tool-rules guard no longer notes commands that only read `/tmp` or `C:/tmp`.** Its row on scratch files in a fixed folder noted any command that names the folder outside quotes, one that lists, reads, searches or deletes there included, so its log could not show whether the row is right. Now it notes only a redirect into the folder, such as `> /tmp/x`, and leaves out names of the shape `mktemp` makes. Any other write there, such as `cp`, `mkdir`, `touch` or `curl -o`, is no longer noted either. The row still only notes and refuses nothing.
