### Fixed

- **Both review prompts say a line right after a table is one of its rows.** The gate reads a table as running up to the next blank line, so on a line written straight under a table a pipe inside backticks still ends a cell, and a 🔴 opening the next cell blocks, as in a code span such as `x | 🔴 race`; the same line after a blank line passes. The prompts said to keep 🔴 out of table rows but not that such a line is one, so a clean review that wrote it there was blocked. Both prompts now say so. Own docs to check: `keep 🔴 out of table rows`.
