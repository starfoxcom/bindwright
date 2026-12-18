### Fixed

- **The review gate reads a table inside a blockquote or a list item the way GitHub draws it (#2037).** A table quoted with `>` or opening a list item was read only by the older table rule, which takes a pipe inside backticks as part of the code span, so a 🔴 opening a cell after such a pipe passed there. Now the gate drops the quote and list markers before it reads a line as a table row, so that 🔴 blocks, as the 🔴 GitHub shows there.
