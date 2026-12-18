### Fixed

- **The starter README and the pre-commit commit message error no longer use em dashes.** Both broke the project's own shipped-text rule, which bans them. A project already set up gets the two README lines rewritten at its next update where they are still as setup wrote them; where it changed them, the update stages the new text for it to settle.
