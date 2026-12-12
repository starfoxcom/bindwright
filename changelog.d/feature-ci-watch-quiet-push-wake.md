### Added

- **ci-watch keeps an event log of each watch and wake (ci-watch 1.15.0, #1888).** A PR that never woke its session left no trace of where its wake went missing, since the state file keeps only the current watches. Now each session's `mods-data/ci-watch/<session>.log` gets one line for each watch that starts, is kept or is dropped, each one that settles, each wake that is held, sent, carried on a tool result, refused or skipped, and each turn and load, with the reason and the load that wrote it. The file keeps its newer half past 256 KB and is swept with the session's other files two days after the session's last write.

### Fixed

- **A PR whose checks settled could lose its wake for good (ci-watch 1.15.0, #1888).** Right before waking, the poll reads the saved file to see whether another loaded copy of the mod already woke the session for that PR. Any save landing while it waited, such as a slow poll overlapping the next one or another hook's save, wrote the settled PR into that file too, so the poll took its own record for another copy's wake and stayed silent, and the PR sat green with nobody told. Each settled watch now names the copy that settled it, and only another copy's record counts as a wake already sent.
