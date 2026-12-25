### Fixed

- **`ci-watch` 1.16.5 no longer asks for research when an open Bindwright update moves to a newer release.** A push that only brings what the later release wrote goes through, as opening such a pull request already did. A hand edit to a file the release wrote still waits, and so does undoing one of its changes.
- **`ci-watch` says when an update's branch is only behind its base.** Opening such a pull request now asks you to merge the base in, instead of asking for five lookups that would not have helped. The message for a push names the same fix.
- **`ci-watch` says when it cannot tell which branch a push carries.** A push it cannot read is told which form it reads, instead of being named as new work on a pull request it has nothing to do with.
- **`ci-watch` lets you save notes while a red review round waits for its research.** An edit in a folder outside any git repository, such as a scratch folder, is no longer refused.
