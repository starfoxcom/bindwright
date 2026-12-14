### Added

- **A project with no CI review counts its local review rounds in the review counts (#1903).** Its two local reviewers' verdicts on each head are logged inside the clone's `.git` folder, and the counts on a computer that shares them read that log, so its merged pull requests are no longer all counted as having skipped the review. Its counts start at the first logged round, so pull requests merged before it are not sent at all.
