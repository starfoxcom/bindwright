### Fixed

- **An update that ships a file in a later PR names the right branch to start from.** When that PR's branch is behind, `/bindwright:update` used to offer a new one cut from `develop` under gitflow, even for a workflow file that ships from `main`. It now names the branch the file ships from.
