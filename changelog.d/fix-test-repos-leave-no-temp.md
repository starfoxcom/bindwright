### Fixed

- **The engine tests no longer fill the temp folder.** Each update test built a throwaway bound repo in the system temp folder and, in two of the test files, never removed it: one run of the suite left about 50 repo copies, and a week of runs on one computer left 2,506 of them, 7 GB in 229,000 files. The shared test helper now removes every repo it made when the test file's process exits, a failed test's included.
