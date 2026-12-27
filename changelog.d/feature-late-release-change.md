### Fixed

- **The release rule says how a late change gets into an open release.** `releases.md` told you to compile the changelog once, and the script refuses a version it already wrote, so a change that arrived after that had no named way in. The rule now says to merge it into the release branch, take back the uncompiled changelog and its fragments, and compile again.
