---
paths:
  - "**/CHANGELOG.md"
  - "**/CHANGES.md"
  - "**/HISTORY.md"
  - "**/VERSION"
  - "**/package.json"
  - "**/pyproject.toml"
  - "**/Cargo.toml"
  - "**/pubspec.yaml"
  - "**/*.csproj"
  - "**/build.gradle*"
  - ".github/workflows/**"
  - ".github/scripts/version_check.py"
  - "changelog.d/**"
  - ".github/scripts/changelog_compile.py"
---

# Releases

How releases are numbered and tagged, and, where the project keeps release branches, how each release reaches them all. `git.md` holds the rest of the git rules.

## Versioning

Size each release by what its users must do:

- **Major:** they must act, or something they use stops working: a command, option or API removed or renamed with no old name kept, a file or save format that old data cannot load, a raised minimum OS, runtime or tool version.
- **Minor:** new features, or changed defaults that keep everything working.
- **Patch:** fixes only.

When a release tool sets the version and the tag, feed it the way its configuration reads and never bump or tag by hand. Otherwise bump every file that carries the version together, and tag the release commit in the style the existing tags use. With a changelog, each change a user must act on goes under `### Breaking`. A project that does not version its releases skips this section.
<!-- TOGGLE:changelog_fragments START -->

Each PR that changes what users get puts its changelog entry in a file of its own under `changelog.d/` (its `README.md` holds the format), never under `[Unreleased]`, so PRs open at the same time never conflict in `CHANGELOG.md`. Any other PR needs no entry. A release runs `python3 .github/scripts/changelog_compile.py <version> <YYYY-MM-DD>` (`python` on Windows) first, before it bumps any file: it folds every fragment, and any entry still under `[Unreleased]`, into the version's dated section and deletes the fragments, and it refuses an unknown heading without writing anything. Add `--description "<one sentence>"` to open the section with one sentence that tells users what the release gives them. When a release tool writes the changelog, the entries go where that tool reads them instead, and `changelog.d/` stays empty.

The script refuses a version the changelog already has. So a change that joins a release after a release branch compiled its changelog goes in by doing the release steps again on that branch, never by adding its entry by hand. First undo every commit there that the release steps or a rewording after them made and that is not undone yet, newest first, with `git revert --no-edit <commit>`. Any other commit, such as a fix, stays. Then run `git fetch origin`, merge `origin/<branch>`, where `<branch>` is the one the release was cut from, and size the version again with that change included. When it needs a larger one, cut the branch for that version from this one, so nothing made on it is lost, and close the old branch's PR. Then do the steps again. Put a rewording back right after the script has run, before anything is built from the changelog.
<!-- TOGGLE:changelog_fragments END -->
<!-- TOGGLE:version_check START -->

<!-- TOGGLE:changelog START -->
`.github/scripts/version_check.py <version>` reads the commits since the last release and refuses a version smaller than they need, or a changelog section that does not match it. Run it before each `git tag <version>`, `gh release create <version>` and `gh pr create` from a `release/<version>` branch; where the guard hooks live in the repo, a hook runs it on those commands by itself. Pick the version and the sections it names; never tag around it.
<!-- TOGGLE:changelog END -->
<!-- TOGGLE:changelog:off START -->
`.github/scripts/version_check.py <version>` reads the commits since the last release and refuses a version smaller than they need. Run it before each `git tag <version>`, `gh release create <version>` and `gh pr create` from a `release/<version>` branch; where the guard hooks live in the repo, a hook runs it on those commands by itself. Pick the version it names; never tag around it.
<!-- TOGGLE:changelog:off END -->
<!-- TOGGLE:version_check END -->
<!-- TOGGLE:code_host_local:off START -->
<!-- TOGGLE:branching_model_gitflow START -->

## Cascade after every merge into `{{MAIN_BRANCH}}`

GitHub does not copy `{{MAIN_BRANCH}}` back into `{{DEV_BRANCH}}`. After a hotfix or release merges:

```bash
git fetch origin
git checkout -b chore/cascade-<name> origin/{{DEV_BRANCH}}
git merge --no-ff origin/{{MAIN_BRANCH}} -m "chore(release): cascade <name> into {{DEV_BRANCH}}"
git push -u origin chore/cascade-<name>
gh pr create --repo <owner>/<repo> --head chore/cascade-<name> --base {{DEV_BRANCH}} --title "chore(release): cascade <name> into {{DEV_BRANCH}}" --body-file <file>
```

The PR names its repo and head, so gh takes neither from the clone's tracking or default-repo settings. Run it as a command of its own.

The hotfix or release is done only when the cascade PR is merged and its branch deleted.
<!-- TOGGLE:github_no_actions:off START -->

## Workflow file changes

GitHub runs a workflow started by a schedule or by a comment on a PR's conversation from the copy on its default branch, so a change to one does nothing until it is there.
<!-- TOGGLE:github_actions_routine_review START -->
The review app also refuses its token to a run whose copy of `claude-code-review.yml` differs from that branch's copy, so its review is never posted.
<!-- TOGGLE:github_actions_routine_review END -->
<!-- TOGGLE:default_branch_is_dev START -->
Because `{{DEV_BRANCH}}` is the default branch, workflow changes are ordinary work PRs into `{{DEV_BRANCH}}`. They reach `{{MAIN_BRANCH}}` with the next release.
<!-- TOGGLE:github_actions_routine_review START -->
A hotfix cut while `{{DEV_BRANCH}}` holds an unreleased change to `claude-code-review.yml` fails its review; release first, then cut the hotfix.
<!-- TOGGLE:github_actions_routine_review END -->
<!-- TOGGLE:default_branch_is_dev END -->
<!-- TOGGLE:default_branch_is_dev:off START -->
Because `{{MAIN_BRANCH}}` is the default branch, a change to `.github/workflows/` lands on `{{MAIN_BRANCH}}` first as a `hotfix/<name>` PR, then cascades to `{{DEV_BRANCH}}`.
<!-- TOGGLE:github_actions_routine_review START -->
A change to `claude-code-review.yml` made on a feature branch fails its review.
<!-- TOGGLE:github_actions_routine_review END -->
Before the first release, while `{{MAIN_BRANCH}}` does not hold the code the checks work on yet, a workflow that checks it cannot pass there, so a workflow change is ordinary work into `{{DEV_BRANCH}}`. A workflow that GitHub starts only from the default branch's copy, as with a schedule or a comment on a PR's conversation, never starts from there, so it goes to `{{MAIN_BRANCH}}` even then.
<!-- TOGGLE:github_actions_routine_review START -->
So do both AI review workflows: `claude.yml` starts on such a comment, and the review app compares `claude-code-review.yml` with the default branch's copy.
<!-- TOGGLE:github_actions_routine_review END -->
<!-- TOGGLE:code_host_github START -->

Issue forms and templates (`.github/ISSUE_TEMPLATE/`) follow the same path: GitHub reads them only from the default branch, so a change merged into `{{DEV_BRANCH}}` stays invisible to everyone opening an issue until the next release. Land it as a `hotfix/<name>` PR too.
<!-- TOGGLE:code_host_github END -->
<!-- TOGGLE:default_branch_is_dev:off END -->
<!-- TOGGLE:github_no_actions:off END -->
<!-- TOGGLE:branching_model_gitflow END -->
<!-- TOGGLE:code_host_local:off END -->
