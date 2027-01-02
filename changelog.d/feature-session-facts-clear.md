### Fixed

- **The prompt cache's countdown survives a reload after a `/clear`** (`session-facts` 1.11.1). The mod kept saving the last reply's time under the session that had ended, so a reload in the new session lost the countdown, and the old session's file held another session's time. The compaction of a big conversation left idle now also runs only in the session that got the last reply, never in one opened after it by a `/clear` or a resume.
