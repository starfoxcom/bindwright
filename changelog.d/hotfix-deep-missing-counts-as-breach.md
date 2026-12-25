### Fixed

- **A review can now block a pull request over a required thing it leaves out,** such as the changelog entry or the `Live check:` line your rules ask for. The review prompts and rules counted a breach only "in the lines it adds or changes", so a missing one could pass. On 30 saved cases, each reviewed once per text, the new one named the missing thing in 6 of 8 cases against 5, and blocked 8 of 22 clean commits against 11, so a missing thing can still slip through. Own docs to check: `in the lines it adds or changes`.
