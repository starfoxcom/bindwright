### Fixed

- **The commit message check holds a subject to 72 characters in all.** It used to count only the description after `type(scope): `, so a subject could run past the 72 characters the git rules allow. Merge, revert and fixup subjects that git writes still pass at any length, and the error message now names the limit. This fixes all four hook managers.
