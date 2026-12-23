### Added

- **The review trial can give each candidate the review prompt CI uses.** The trial script takes a prompt per candidate, so a trial can replay the prompt your reviews really run with, or compare it with a draft on the same model. Without one, candidates get the trial's own short prompt as before. The skill also warns when Claude Code would give the reviewers an advisor, a second model that can help a candidate and hide what it finds on its own.

### Changed

- **The review tiers move to the 5.6 models.** The routine review now runs `claude-sonnet-5-6` at medium effort and the deep review `claude-opus-5-6` at high; the backup stays `claude-opus-5-5` at high. On 85 past commits with known defects, the old routine setting let 34 through, 25 of them serious, and the new one let 2 through, 1 of them serious, at about a third of the cost per review. The new deep setting lost fewer points than the old one at about 30% less. An update brings the new models unless your project changed its own in `.github/review-gate.yml`, and [every result and the reason for each pick](https://github.com/starfoxcom/bindwright/blob/main/docs/review-model-trials.md) is on the trials page.
