### Fixed

- The review gate reads a review's tables the way GitHub draws them: in a real table (a header row above a delimiter row with as many cells), a row splits on every pipe a backslash does not escape, code spans included, so a 🔴 that opens a cell after a pipe inside backticks now blocks, as the 🔴 GitHub shows there. A table row quoted in backticks on any other line still reads as one code span.
