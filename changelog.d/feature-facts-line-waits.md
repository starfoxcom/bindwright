### Fixed

- **The facts line no longer shows the wrong hour right after a mod reloads.** A prompt sent while the session-facts mod (1.9.1) was still starting got the time in UTC and a context figure measured against the wrong size, and the reply copied both. The prompt now waits for the start to finish, which takes a moment.
