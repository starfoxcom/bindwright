### Fixed

- **A local-only setup keeps the release check and FindWright's folder out of git too.** With `localOnly` on, `.github/scripts/version_check.py` (which only the assistant's version hook runs) and the `.findwright/` folder no longer show up in `git status` as files to commit.
