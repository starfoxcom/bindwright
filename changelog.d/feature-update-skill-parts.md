### Fixed

- **`/bindwright:update` keeps every step in reach.** Its instructions were one file of 72 KB. When a long update filled the session and Claude Code summarized it, only the first part of that file came back, so the later steps were gone. A session that read the file by hand could also get it cut in the middle. The long steps now sit in a file each, which Claude reads right before the step, and again after a summary. The steps themselves are the same.
