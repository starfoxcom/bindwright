### Fixed

- **A new list item next to one you reworded no longer comes back as a clash.** `/bindwright:update` merges Markdown files line by line, so an item a release added right beside one the project had reworded was reported as a clash, though nothing needed a choice. In a bulleted list both are now kept: the project's wording, and the new item in its place. The same goes for an item the project added beside one a release reworded. A clash where both sides changed the same item still comes back, and so does one in a numbered list or with items longer than a line.
