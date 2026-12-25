### Fixed

- **The local review of a review workflow pull request now parses each workflow file it changes.** `review-workflow.md` names two commands that install nothing globally, one for Node and one for uv, since many computers have no YAML parser at hand and a syntax error could pass the one review that pull request gets. When neither can run, the pull request says so.
