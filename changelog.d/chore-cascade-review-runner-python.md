### Changed

- **Reviews on your own runner no longer leave a copy of Python on it.** The routine review now uses the runner's own Python when it is 3.11 or newer, and sets one up only when it is not. Before, every self-hosted runner that took a review kept a copy of about 300 MB.
