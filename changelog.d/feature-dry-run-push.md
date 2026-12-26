### Fixed

- **A practice push no longer spends the research the real push needs.** After a red review round, the `ci-watch` mod holds the next push until five lookups ran, and it counted a `git push --dry-run` as that push, so the real one right after it was refused until five more were done. A plain `git push --dry-run` or `git push -n` on the Bash tool now passes at once and spends nothing. One that also commits, sends a real push, carries an option the mod does not know, or runs in PowerShell still counts as a real push (mod 1.16.7).
