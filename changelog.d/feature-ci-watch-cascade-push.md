### Fixed

- **An open cascade PR can take `main` in again without new lookups.** The `ci-watch` mod (1.16.10) let a cascade PR open without the five lookups, but held a later push to it that merged `main` in again, as after a hotfix. Such a push now goes on too, as long as every commit it leaves on the PR is on a protected branch whose rules require a pull request, or is a merge that git makes the same way by itself. A push with any other commit, or with an edit inside a merge, still waits for the lookups.
