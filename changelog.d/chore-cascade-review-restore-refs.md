### Security

- **The reviews restore the base branch's config without running git hooks.** Before the paid first attempt, both review workflows copy the base branch's `.claude`, `CLAUDE.md`, `.husky` and other config paths into a working copy of the PR. Git hooks ran while that copy was built and on the first checkout of each path, so on a runner whose git config points `core.hooksPath` at a folder the PR controls, the PR's hook ran with the API key in its environment. Both now run without hooks, and the retry that ran without them is gone. Paths are listed with `ls-tree -r`, so a base path that holds an empty tree is skipped as the official action skips it.

### Fixed

- **The routine review reads the base branch by its full name.** The restore, every pre-screen diff and the reviewer's own `git diff` instruction use `refs/remotes/origin/<base>`, since a tag named `origin/<base>` resolves before the remote branch. Own docs to check: `origin/$BASE_REF`, `origin/$BASE...HEAD`, `second try without hooks`.
