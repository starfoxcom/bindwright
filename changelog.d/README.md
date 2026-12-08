# Changelog fragments

Each pull request that changes what users get adds one file here instead of editing `CHANGELOG.md`, so two pull requests open at once never touch the same lines.

- Name the file after the branch, with `/` turned into `-`: `feature-changelog-fragments.md`.
- Inside, write the section heading and the entry the way `CHANGELOG.md` does, one or more of `### Breaking`, `### Added`, `### Changed`, `### Removed`, `### Fixed` and `### Security`, each followed by its bullets. [CONTRIBUTING.md § Versioning](../CONTRIBUTING.md#versioning) says which heading a change goes under.

```markdown
### Fixed

- **What changed, in one line a user understands.** What it means for them, in a sentence or two.
```

At release time `python tools/changelog_compile.py vX.Y.Z <YYYY-MM-DD>` folds every fragment into the version's dated section of `CHANGELOG.md` and deletes them. This file stays.
