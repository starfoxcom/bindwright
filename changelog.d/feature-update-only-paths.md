### Added

- **An update can write just the files you name.** When a file of an update ships in a pull request of its own, such as the review workflow, `/bindwright:update` now writes that file alone on its branch. Before, it ran the whole update there and then put every other file back by hand, one by one.

### Fixed

- **An update merges a renamed skill you already moved.** When a session skill sat under its new name while the update's record still held the old one, the update offered its whole text to merge by hand and called the old file deleted. It now looks the file's last version up under the old name and merges your edits as usual.
