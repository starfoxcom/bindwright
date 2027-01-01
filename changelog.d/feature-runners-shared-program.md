### Added

- **Local runners on Linux can share one program and a memory limit.** `/bindwright:local-runners` now offers a script, for Linux and WSL with systemd, that keeps one read-only copy of GitHub's runner program for every runner on the computer, over 400 MB less for each further runner. It checks each download against GitHub's SHA-256 and looks for a new version once a day. The same step gives a repo's runners one memory limit together, 8 GB at most, so a job that runs away cannot take the computer's memory. `runner-share.sh detach` gives a runner its own program back.
