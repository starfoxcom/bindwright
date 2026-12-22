### Fixed

- **Asking the mod version check for its help no longer opens a browser page.** `python tools/mod_version_check.py --help` handed `--help` on to `git merge-base`, and on Windows git answers that by opening its HTML manual. The script now prints its own usage, and refuses any other option instead of passing it to git.
