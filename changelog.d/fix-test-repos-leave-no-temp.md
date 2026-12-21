### Fixed

- **The engine tests no longer fill the temp folder.** Some update tests built a throwaway bound repo in the system temp folder and never removed it: one run of `update.test.js` and `update-trailing-record.test.js` left 49 repo copies, and a week of runs on one computer left 2,506 of them, 7 GB in 229,000 files. The shared test helper now removes every repo it made when the test file's process exits, a failed test's included.
