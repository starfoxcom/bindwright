### Added

- **The doctor finds secret files in the folder your site is published from.** `/bindwright:doctor` now lists any `.env` file, `.git` folder, database dump or backup copy in the folders that go live, before a deploy puts them where bots look for them. It goes by name only, opens none of them and sends nothing.
