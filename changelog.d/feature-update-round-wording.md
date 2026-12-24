### Changed

- **`docs/security-posture.md` reads right once it is filled in.** Its opening no longer tells you to fill in tables you already filled in, and setup asks about the two rows a repo can't answer: developer machines and third-party apps.

### Fixed

- **The reason for the routine review model uses the same numbers as the release notes,** and says plainly that the model before it is the one that costs about three times as much.
- **`/bindwright:update` asks less and says more:**
  - It gives reasons only for the review models it asks about.
  - It looks for a rule of your own on when review models may change, and asks whether Bindwright's trial counts for it.
  - It points out a comment in your review settings that the new models make false.
  - It keeps your own table of review models and changes only the names you agreed to, without a second question.
  - A file you own that already holds the new text settles by itself.
  - It says early that the helper's pin needs a pull request of its own.
  - It names entries in `.bindwright/owned` that no longer protect a file.
  - It reads a session skill again before running it, when the update changed that skill.
