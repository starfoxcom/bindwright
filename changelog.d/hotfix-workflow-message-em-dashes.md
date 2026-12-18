### Fixed

- **The review workflows' log messages and check titles drop their em dashes.** Each `::error::`, `::notice::` and `::warning::` line and each skipped-review check title in `claude.yml` and `claude-code-review.yml` now reads as a plain sentence, as the rest of the shipped text does. The verdict line, the review heading and the `@claude review this PR` trigger keep their exact text, since the gate and people's own comments match them.
