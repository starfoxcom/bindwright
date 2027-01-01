### Fixed

- **An open cascade PR can take `main` in again without new lookups.** The `ci-watch` mod let a cascade PR open without the five lookups, but held a later push to it that merged `main` in again, as after a hotfix. From 1.16.10 such a push from the session's own folder goes on too, when every commit it leaves on the PR is on a protected branch whose rules require a pull request, or is a merge that git makes the same way by itself. The same push from another folder still waits for the lookups, and so does one that adds work of its own or an edit inside a merge.
