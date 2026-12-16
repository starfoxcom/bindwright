### Added

- **`/bindwright:review-trial` can test a draft review guide.** Name a draft of `.github/review-guide.md`, such as one with a new checklist item, and the trial runs today's review model and effort twice on the same past pull requests: once by today's guide and once by the draft. The report says whether the draft caught more known findings or only added false blocks, so a checklist change is measured before it merges.
