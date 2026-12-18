### Fixed

- **A deep review now reviews the commit it put on hold (#1979).** It used to read the PR's head again once it started, so a push in between left the new head without the hold, and a deep review asked by hand could show the gate green on the routine review alone until its verdict landed. Now the hold, the review and the verdict all name one commit, and a later push gets its own checks.
