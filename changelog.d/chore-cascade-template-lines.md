### Fixed

- **Both review prompts say that the template check lists lines too.** Since 8.31.0 the check also lists the unedited lines of a Markdown file your project edited, but the prompts of the routine and the deep review still spoke of whole files only. A reviewer reading that strictly could have blocked your pull request over a mistake in Bindwright's own lines. The review guide already had it right.
