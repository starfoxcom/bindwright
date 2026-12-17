### Fixed

- **On Windows, setup upgrades a lefthook older than 2.2.4.** There an older lefthook cuts short every hook command that holds a double quote, so the commit message check refused every commit, good messages included. Setup used to keep any lefthook it found; it now offers the upgrade in its plan, saying what it replaces, and `git.md` names the version a Windows computer needs.
