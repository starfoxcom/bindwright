### Fixed

- **A usage pause ends when you switch to an account with no 5-hour window.** After a `/login` to another account, the `usage-guard` mod ended a pause only when the new account reported the same window the pause was for. A verified Ultra account has no 5-hour limit, so a pause on the 5-hour window of a Pro or Max account stayed on, and every session waited for the old reset. From 1.4.2 a window the new account does not report counts as clear, once a session has read the new account's limits and none of them is near its line. A pause an older version wrote still waits for its reset.
