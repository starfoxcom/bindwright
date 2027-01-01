### Fixed

- **The private words guard sees two more ways a write can leave a private repo.** A repo option whose quotes split it behind an empty variable, as in `$E"-"Ro/public-tool`, now counts as one. And Windows PowerShell 5.1 joins every word after it, the repo option included, to a word with a space that ends in a backslash. So a `gh` write in PowerShell that holds a listed word is now refused when a backslash in the command stands right before anything but a letter, a digit or one of `_ . * -`, even where nothing would be joined. The refusal says how to write it instead.
