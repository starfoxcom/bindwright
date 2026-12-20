### Fixed

- **The layout check no longer reports wrapped inline text as overlapping.** An inline element that wraps onto a second line, such as a long code span in a paragraph, was measured as one box covering every line it sits on, so any other inline element on those lines read as an overlap. The check now measures each line of an element on its own and reports an overlap only where two of those lines meet; on the changelog page that removes 30 false findings and leaves none.
