### Fixed

- **The changelog compile names the right line when it refuses an entry under `[Unreleased]` (#1930).** An unknown heading or a stray line left under `[Unreleased]` in `CHANGELOG.md` was reported by its place inside that section, such as "line 1", so the line it named was the file's title. It now names the line in `CHANGELOG.md` where the problem sits. Fragments in `changelog.d/` were already reported by their own lines.
