### Fixed

- **An update on an older branch no longer asks you to settle a clash your git-ignored file already settled.** `.claude/settings.local.json` is the usual one: every branch shares that one file, so it can already hold a release's change while the branch's record is older, and the update then staged a conflict over lines Bindwright itself had changed. The update steps now say how to recognise that and leave your file alone. When a line of yours could be a reworded copy of one the release removed, such as a permission dropped for safety, you are still asked.
