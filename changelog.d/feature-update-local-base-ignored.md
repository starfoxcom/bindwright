### Fixed

- **An update on an older branch no longer reports a false conflict on files git ignores.** A file git ignores, such as `.claude/settings.local.json`, stays as it is when the branch changes, so it already holds what the clone's last update wrote. An update now takes that file's base from the record that update kept in git's folder, instead of from the older record a branch cut before it carries, so a hotfix branch's update no longer stages a copy under `.bindwright/incoming/` for a file with nothing to merge.
