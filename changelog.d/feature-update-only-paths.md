### Added

- **An update can write just the files you name.** When a file of an update ships in a pull request of its own, such as the review workflow, `/bindwright:update` now writes that file alone on its branch. Before, it ran the whole update there and then put every other file back by hand, one by one.
