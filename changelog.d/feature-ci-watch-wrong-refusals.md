### Fixed

- **`ci-watch` 1.16.5 no longer asks for research when an open Bindwright update moves to a newer release.** A push that leaves the pull request holding only what the release wrote goes through, as opening such a pull request already did.
- **`ci-watch` says when an update's branch is only behind its base.** It asks you to merge the base in, instead of asking for five lookups that would not have helped.
- **`ci-watch` says when it cannot tell which branch a push carries.** A push that shares its command with other steps is told to run on its own, instead of being named as new work on a pull request it has nothing to do with.
- **`ci-watch` lets you save notes while a red review round waits for its research.** An edit in a folder outside any git repository, such as a scratch folder, is no longer refused.
