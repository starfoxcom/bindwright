### Fixed

- **The review gate no longer passes a review that called itself blocking earlier on.** A `🟢 LGTM` last line used to pass over an earlier `**Verdict**: 🔴 must fix` line or a 🔴 opening a table cell, and a last line such as `🟢 LGTM with caveats` passed too. Both now block. Read against this repo's last 2,872 review verdicts, the change turns no passing review into a block.
