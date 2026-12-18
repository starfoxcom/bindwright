### Fixed

- **Both review prompts say a pipe in backticks still ends a table cell.** The prompts said a 🔴 or `Blocking` is safe inside inline backticks on the same line. The gate splits a table row on every unescaped pipe the way GitHub draws it, code spans included, so a clean review that put a code span holding a pipe and then a 🔴 at the start of the next cell was blocked. Both prompts now say so and keep 🔴 out of table rows. Own docs to check: `inside inline backticks on the same line`.
