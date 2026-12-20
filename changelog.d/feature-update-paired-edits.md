### Changed

- **`/bindwright:update` now looks for project rules that pair a change with another edit.** When a project's own rules ask for an edit elsewhere whenever certain files change, such as a CI doc that must change with any workflow edit, or a `LINT.IfChange` block names another file, the update lists each rule that a file it changed matches and makes that edit in its PR on a yes, so a review holding the project to the rule no longer blocks the update's PR for a missing edit.
