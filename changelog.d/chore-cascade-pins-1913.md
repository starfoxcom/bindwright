### Changed

- **The review workflows pin the review action at v1.0.298 (#1913).** On a pull request the action now stops when it cannot restore a configuration file the base branch holds, where it used to go on without that file, and it builds its copy of other people's comments from GitHub's rendered text. The reviews pass their own prompt, so that copy is not used, and every input the workflows pass and every output they read is unchanged. Projects get the new pin at their next update.
