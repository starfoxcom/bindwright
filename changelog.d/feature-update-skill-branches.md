### Fixed

- **An update no longer stops for a branch it is about to leave.** When you start `/bindwright:update` on a branch with an older bind record, it goes on when it can move to a branch of its own, and stops only when the branch it ends up on is still behind.
- **An update asks you to create a missing `develop` before it needs one.** Under gitflow, when the remote has no `develop` yet and `main` is the default branch, `/bindwright:update` hands you the line that creates it at the start, so its pull request has a branch to open into. With another default branch it says why it cannot and stops.
- **A pull request that ships a held-back file is sent to the right branch when yours predates the setup.** `/bindwright:update` now names the branch the file ships from there too.
