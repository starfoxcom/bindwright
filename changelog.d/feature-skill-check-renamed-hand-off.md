### Fixed

- **The close-session check no longer says a hand-off was never written when the last one was moved to its new name (#1955, skill-check 1.2.2).** A project that keeps its hand-off in a dated file was warned at every close when the session renamed the last file with `git mv`, `mv`, `Move-Item` or `Rename-Item`, or wrote it through a shell redirect, since the check counted only the file-writing tool. It now counts those too, and still fails a close that only reads or lists a hand-off file. Each project takes the new step at its next update.
