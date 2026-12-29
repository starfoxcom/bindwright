### Fixed

- **An update's small first PR follows your commit format.** The PR that moves the pin of Bindwright's helper used a fixed title without a scope, which breaks the commit rule Bindwright itself installs, so a review could block it. It now has a scope, and a project with another format gets its own.
- **An update gets a branch of its own in every project whose update opens a pull request.** Only projects whose reviews check Bindwright's template text got one, so in the others the update ran on whatever branch was checked out, beside unrelated work. When your branch holds a setup, answers or an earlier update that the branch updates land on does not have yet, the update stays on your branch.
- **A shipped file no longer reads as still waiting.** A file that ships in a later pull request keeps its entry in Bindwright's record until the next update. The update now says so, and leaves the file out of what is still to do.
