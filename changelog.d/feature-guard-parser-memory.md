### Fixed

- **Checking a PowerShell command no longer takes gigabytes of memory.** Each PowerShell command the guard hooks read could use up to 2.5 GB for about a second on Node 24, since Node spent it optimizing one very large function of the PowerShell parser. It now stays near 100 MB and takes about a tenth of a second, on every Node version from 18 to 26, and reads commands the same way as before.
