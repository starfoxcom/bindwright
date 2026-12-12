### Fixed

- **The layout check finds the browsers it started on every `ps`, and under any terminal width (#1901).** On macOS and Linux it listed processes with both columns in one `-o`, which a `ps` that follows POSIX reads as a single column, and without `-ww`, so an exported `COLUMNS` cut each command line short; either way it could miss a browser it left running and its profile folder. Each column now has its own `-o`, and the command line is read in full.
