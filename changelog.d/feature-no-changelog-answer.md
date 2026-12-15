### Added

- **A project can keep no changelog.** Setup asks "Keep a changelog?" when a repo with commits has no `CHANGELOG.md`, and a no saves `"changelog": false`: the bind then writes no `CHANGELOG.md`, no `changelog.d/` folder and no fold script, and no rule, release step or session-close step points at a changelog. An update of a project that owns a missing `CHANGELOG.md` offers the same answer before it runs (#1928).
