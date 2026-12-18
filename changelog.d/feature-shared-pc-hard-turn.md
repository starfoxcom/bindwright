### Changed

- **The shared PC seat is a hard 15-minute turn, background tasks included (shared-pc 1.3.0).** A seat's turn starts when it is granted. Once it is over and another session waits, the seat passes at once, whatever the holder still runs, so a long background job no longer keeps everyone else waiting. When a background task was still running as its seat passed, its session is woken with a prompt to stop the task or split the work into pieces that each fit one turn, and its heavy commands and holds are refused until that task ends (its notice, `TaskStop`, or releasing the PC). A hold taken while nobody waited keeps its own end, itself at most 15 minutes away. The band turns yellow once the turn is over, instead of after 30 minutes.

### Fixed

- **A command that only reads a file no longer counts as heavy work.** `grep`, `rg`, `cat`, `head`, `tail`, `less`, `wc`, `ls`, `Get-Content` and `Select-String` are light whatever path they name, so a heavy pattern that matches a path, such as a profiling folder, no longer makes a read of that path wait for the seat. The example project rule in the mod's heavy list now matches such a folder only as the command or a shell's script.
