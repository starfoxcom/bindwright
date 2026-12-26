### Fixed

- **A practice push no longer spends the research the real push needs.** After a red review round, the `ci-watch` mod holds the next push until five lookups ran, and it counted a `git push --dry-run` as that push, so the real one right after it was refused until five more were done. A dry run now passes at once and spends nothing. A command that also commits or sends a real push is held as before (mod 1.16.7).
