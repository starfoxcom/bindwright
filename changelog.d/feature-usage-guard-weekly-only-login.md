### Fixed

- **A usage pause ends when you switch to an account with no 5-hour window.** After a `/login` to another account, the `usage-guard` mod (1.4.2) ended a pause only when the new account reported the same window the pause was for. A verified Ultra account has no 5-hour limit, so a pause on the 5-hour window of a Pro or Max account stayed on, and every session waited for the old reset. A window the new account does not report now counts as clear once it reports at least one window and none of them is near its limit.
