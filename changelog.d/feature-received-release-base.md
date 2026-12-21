### Fixed

- **An update on an older branch no longer reports a false conflict on a git-ignored file you edited.** `.claude/settings.local.json` is the usual one: when your copy already held the last release's changes but the branch's record was older, the update staged a conflict over lines Bindwright itself had changed. It now reads from your copy whether that release already reached it, and leaves the file alone when it did. A copy that got only a part of the release, or none of it, is still offered the rest.
