### Fixed

- **Fewer clashes over text your workflow files already have.** A file that ships in a later PR, such as a review workflow, can land with a line of your own in it. The next update then compared it with a base one or more releases too old, so it reported clashes over lines that were already there. It now takes the text that landed as the base once merging that text into your copy changes nothing. A copy that holds only part of it keeps the older base, so the rest is still offered (#2405).
