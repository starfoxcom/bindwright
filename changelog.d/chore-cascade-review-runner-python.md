### Changed

- **A review on your own runner uses the system's Python when it is 3.11 or newer.** The routine review then takes `/usr/bin/python3` and leaves no copy of Python on the runner. With any other Python, such as an older one or a version manager's, it still sets one up, as it did on every self-hosted runner before: a copy of about 300 MB.
