### Fixed

- **A public roadmap that names no repo is caught.** `advanced.publicRoadmap` takes a repo, but accepted a project board such as `<owner>/13` without a word, and the update then wrote the roadmap's script for a repo that does not exist. Bindwright now refuses a public roadmap that names the project's own board, and `/bindwright:update` and `/bindwright:doctor` ask GitHub whether the repo exists and say what to change when it does not.
