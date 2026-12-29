### Fixed

- **An update's small first PR follows your commit format.** The PR that moves the pin of Bindwright's helper used a fixed title without a scope, which breaks the commit rule Bindwright itself installs, so a review could block it. It now has a scope, and a project with another format gets its own.
- **An update gets a branch of its own in more projects.** Only projects whose reviews check Bindwright's template text got one, so in the others the update ran on whatever branch was checked out, beside unrelated work. Those now get one too, unless your branch itself changed one of the files Bindwright wrote, or the branch updates land on has no setup yet. Then the update runs on your branch, as before.
- **A shipped file no longer reads as still waiting.** A file that ships in a later pull request keeps its entry in Bindwright's record until the next update. The update now says so, and leaves the file out of what is still to do.
