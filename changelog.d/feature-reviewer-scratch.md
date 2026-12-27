### Fixed

- **A review trial cleans up after itself.** Each reviewer and judge of `/bindwright:review-trial` now works in a temp folder of its own and deletes it at the end, and the skill removes what one that was cut off left behind. Replaying old commits ran their tests as they were then, so leaks fixed long ago came back, and on one computer they had filled 16.8 GB.
- **Two reviewers on the same change no longer overwrite each other's files.** The rules for the two local reviews, on a pull request that edits the review workflow and in a project without CI reviews, now give each reviewer a scratch folder of its own.
- **A script's headless browser really stops.** The rule on scratch files now says to stop a browser by its profile folder and to let it pick its own debugging port. On Windows the process a script starts can hand over to another one and exit, so stopping it left the browser running.
