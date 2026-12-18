### Fixed

- **Text setup writes for people no longer breaks the project's own writing rule.** The README a new project starts with, and the pre-commit commit message error, used em dashes, which the shipped-text rule bans. A project already set up gets the two README lines rewritten at its next update where they are still as setup wrote them; where it changed them, the update stages the new text for it to settle.
