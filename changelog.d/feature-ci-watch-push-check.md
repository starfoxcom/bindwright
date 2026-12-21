### Fixed

- **A push from another repo's folder is no longer taken for a push to your open pull request.** While a pull request is open, the ci-watch mod (1.16.4) holds a push that changes it until the research is done. A plain `git push` from another clone was held too, because the push names no remote. The mod now checks every remote that clone could push to, and lets the push go when none of them is the pull request's repo.
- **Moving an open update pull request to a newer release needs no new research.** When a push leaves the pull request changing only files the bind record holds back, each at the text the record keeps, beside Markdown docs edited in place, ci-watch lets it go, as it does when such a pull request opens.
