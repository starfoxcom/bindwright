### Added

- **The doctor looks for secret files in the folder your site is published from.** `/bindwright:doctor` now names `.env` files, `.git` folders, database dumps and backup copies in the folders that go live, before a deploy puts them where bots look for them. It goes by file name alone: a `.sql` file or an archive counts when its name says backup, dump, db or database, and a secret in a file with another name is not found. It opens none of the files and sends nothing.
