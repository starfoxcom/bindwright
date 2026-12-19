### Fixed

- **Both review prompts say a line right after a table is one of its rows.** The gate reads a table as running up to the next blank line, so a line written straight under the table counts as a row, and a 🔴 opening its first cell blocks. The prompts said only to keep 🔴 out of table rows, so a clean review that put its verdict line right under a table, with no blank line between, was blocked. Both prompts now say that line is a row too.
