### Changed

- **An update lands the helper pin without a stash.** `/bindwright:update` now carries the uncommitted update along while it commits the one pin file on its own branch, instead of stashing the rest and copying the pin back. Changes of your own that were there before stay uncommitted.

### Fixed

- **The two local reviewers of a review workflow PR see where a tied edit ships.** The rule told the author to name that edit in the PR's body "so the reviewers know where it is", but gave each reviewer only the diff and its own prompt, so a review could block on the edit as missing. They now get those lines of the body, and nothing else from it. Own docs to check: `only the PR's diff and its own prompt`, `only the PR's diff`.
- **A project with its own text size scale no longer breaks the list of careless screen signs.** The line on text sizes asked for steps that are each clearly larger than the one below, which read as a fault in a scale with close sizes. It now asks for the project's own scale, and for clear steps only where there is none yet. Own docs to check: `short scale defined once`, `clearly larger than the one below`.
- **Internal work stays out of the changelog.** `git.md` and the `ROADMAP.md` step of `/close-session` asked for a changelog entry for every finished item. They now ask for one only when the item changes what users get, as `releases.md` already did. Own docs to check: `changelog entry goes in a file of its own`, `its changelog entry is added as a file`, `deleted here and added to`.
