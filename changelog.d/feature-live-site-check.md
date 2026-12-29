### Added

- **The doctor asks your live site for files that must never be public.** `/bindwright:doctor` can now ask the site itself for `.env` files, `.git` files and the usual backup names, 15 fixed paths in all, and names each one the site serves. It asks only once the site proves it is yours: the doctor offers to write a small `bindwright-proof.txt` for you to publish, and until the site serves that same text it sends no other request. It never shows or saves what an exposed file holds. It needs Node 18 or later. A secret under any other name or path is not found.
