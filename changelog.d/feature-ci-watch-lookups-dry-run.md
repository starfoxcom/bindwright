### Fixed

- **A practice push starts no watch.** A `git push --dry-run` or `git push -n` sends nothing, but `ci-watch` could start watching a pull request because of one, or take a commit someone else pushed within the hour for this session's own. ci-watch 1.16.8 leaves a plain practice push on the Bash tool alone.
- **Lookups you make while the other checks still run count toward the fix.** After a red round, `ci-watch` asks for five web lookups before the next push, and it counted only those made after its own message, which waits for every check to finish. ci-watch 1.16.8 also counts the ones made since the round's first check failed, by the time GitHub gives for it. Lookups from before that still do not count, and the number stays at five.
