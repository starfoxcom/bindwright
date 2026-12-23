### Added

- **Setup tells you which models review your pull requests, and asks if that's OK.** `/bindwright:setup` names the model and effort of the review on every change, of the deeper one for risky changes and of the backup, says in a line why each was picked, and links the full comparison. Keep them, or choose others for any of the three. Your choice is saved with the project's other answers (`advanced.reviewModels`), so an update keeps it.

### Changed

- **An update asks before it changes your review models.** When a review runs on something else than our pick or your saved choice, `/bindwright:update` says from which model to which and why, and lets you move, keep what you have, or pick. That covers a pick that a release changed and a model you edited yourself in `.github/review-gate.yml`. Until now a new pick arrived with the update without a question.
