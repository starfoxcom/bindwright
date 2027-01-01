### Fixed

- **The private words guard sees two more ways a write can leave a private repo.** A repo option whose quotes split it behind an empty variable, as in `$E"-"Ro/public-tool`, now counts as one. So does a PowerShell word with a space that ends in a backslash, since Windows PowerShell 5.1 joins every word after it to it, the repo option included. The guard refuses such a write when it holds a listed word.
