# Git rules

## Commits

One logical change per commit. Never mix a feature with a refactor, or a fix with config.

```
<type>(<scope>): <imperative description>
```

- 72 characters max. Imperative verb: `add`, `fix`, `remove`, `update`, `refactor`, `extract`.
- `scope` is the system or layer touched.
- Types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore` (build, CI, tooling, deps), `data` (app data, configs, assets), `style` (formatting only).
<!-- TOGGLE:attribution_guard START -->
- No AI-attribution lines anywhere: no co-author trailers, "generated with" footers or session links in commits, PR titles, PR bodies or comments. `.claude/settings.json` turns off the harness's own trailers, and the `no-ai-attribution` hook catches the ones written by hand.
<!-- TOGGLE:attribution_guard END -->
<!-- TOGGLE:assistant_files_local START -->

### The assistant's files stay on this computer

`CLAUDE.md`, `.claude/`, `.bindwright/` and the other files setup wrote for the assistant are listed in this clone's `.git/info/exclude`, an ignore list git keeps out of every commit, so they never reach a commit, a push or a pull request.

- Stage files by name. Never `git add -f` an excluded file, and never move its line into `.gitignore`, which the whole team shares.
- Leave those files' names out of commit messages, PR bodies and comments.
- A fresh clone has neither the files nor the list: run `/bindwright:setup` there, which writes the list before any file.
<!-- TOGGLE:assistant_files_local END -->
<!-- TOGGLE:code_host_local START -->

## Save points

A save point is a commit: a saved step you can always go back to. Make one after each piece of work that works, with one change per save point. Stage the files that belong to it with `git add <file>`, then commit with a short message that says what changed, such as `feat(login): add the sign-in form`.

- See what has changed since the last save point with `git status` (which files) and `git diff` (what changed inside them).
- Undo changes you have not saved yet, in one file, with `git restore <file>`.
- Undo a save point you already made with `git revert <commit>`. It adds a new save point that reverses the old one, so nothing is lost.
- Never use `git reset --hard` or a force push. They throw away saved work, and nothing brings it back.
- This project lives only on this computer. Git keeps its history here, but nothing else keeps a copy, so back up the whole folder: copy it to another drive, or keep it in a folder that a cloud-sync service updates.
<!-- TOGGLE:code_host_local END -->

---

<!-- TOGGLE:code_host_local:off START -->
<!-- TOGGLE:branching_model_gitflow START -->
## Branches (Gitflow)

| Branch | From | Merges into |
|---|---|---|
| `{{MAIN_BRANCH}}` | | Production. Every release commit is tagged. |
| `{{DEV_BRANCH}}` | | Integration. Base for all work. |
| `feature/<name>` | `{{DEV_BRANCH}}` | `{{DEV_BRANCH}}` |
| `release/<version>` | `{{DEV_BRANCH}}` | `{{MAIN_BRANCH}}`, then cascade to `{{DEV_BRANCH}}` |
| `hotfix/<name>` | `{{MAIN_BRANCH}}` | `{{MAIN_BRANCH}}`, then cascade to `{{DEV_BRANCH}}` |
| `chore/cascade-<name>` | `{{DEV_BRANCH}}`, with `{{MAIN_BRANCH}}` merged in | `{{DEV_BRANCH}}`: the cascade after a release or hotfix (`releases.md`) |

- Kebab-case names: `feature/user-auth-flow`.
- Never push directly to `{{MAIN_BRANCH}}` or `{{DEV_BRANCH}}`.
<!-- TOGGLE:default_branch_is_dev START -->
- `{{DEV_BRANCH}}` is the GitHub default branch, so `gh pr create` targets it automatically. Pass `--base {{MAIN_BRANCH}}` only for release and hotfix PRs.
<!-- TOGGLE:default_branch_is_dev END -->
<!-- TOGGLE:default_branch_is_dev:off START -->
- The GitHub default branch is `{{MAIN_BRANCH}}`, so always pass `--base {{DEV_BRANCH}}` to `gh pr create` for work PRs.
<!-- TOGGLE:default_branch_is_dev:off END -->
<!-- TOGGLE:branching_model_gitflow END -->
<!-- TOGGLE:code_host_local:off END -->

<!-- TOGGLE:code_host_local:off START -->
<!-- TOGGLE:branching_model_trunk START -->
## Branches (trunk-based)

| Branch | From | Merges into |
|---|---|---|
| `{{MAIN_BRANCH}}` | | The only long-lived branch. Release commits are tagged. |
| `feature/<name>` | `{{MAIN_BRANCH}}` | `{{MAIN_BRANCH}}` |
| `hotfix/<name>` | `{{MAIN_BRANCH}}` | `{{MAIN_BRANCH}}` |

- Kebab-case names: `feature/user-auth-flow`.
- Never push directly to `{{MAIN_BRANCH}}`.
<!-- TOGGLE:branching_model_trunk END -->
<!-- TOGGLE:code_host_local:off END -->

<!-- TOGGLE:code_host_local:off START -->
### Keep branches current

When the base branch advances, merge it into your open branches before continuing (`git fetch origin`, then `git merge origin/{{DEV_BRANCH}}` on the work branch, then push). Never rewrite a branch someone else has pulled.

### Scope

A branch changes one concern. A tangential bug gets its own branch. Before coding, list the directories the work will touch; anything outside the branch's scope becomes a prerequisite branch and PR that merges first.

### Check the branch before the first edit

Run `git branch --show-current` before editing. Switch or branch first, then edit. If you notice you edited on the wrong branch, stop and say so instead of stashing and moving the work silently.

---

## Merging

<!-- TOGGLE:merge_style:squash START -->
- Work PRs squash-merge: `gh pr merge <pr> --squash --delete-branch`. The PR title becomes the commit, so it must follow the commit format above, in 64 characters or fewer (GitHub appends ` (#123)`). One PR is one logical change; the commits inside it serve review only.
- A branch stacked on a PR that was just squash-merged still carries the parent's commits. Before continuing, run `git rebase --onto origin/{{DEV_BRANCH}} <old-parent-tip>` and force-push the stacked branch.
<!-- TOGGLE:merge_style:squash END -->
<!-- TOGGLE:merge_style:merge START -->
- Every PR merges with a merge commit: `gh pr merge <pr> --merge --delete-branch`. Keep each commit buildable, and read history with `git log --first-parent`.
<!-- TOGGLE:merge_style:merge END -->
<!-- TOGGLE:merge_style:rebase START -->
- Work PRs rebase-merge: `gh pr merge <pr> --rebase --delete-branch`. Every commit must build on its own, so squash fixup commits on the branch before merging.
<!-- TOGGLE:merge_style:rebase END -->
<!-- TOGGLE:branching_model_gitflow START -->
- Release PRs (`{{DEV_BRANCH}}` into `{{MAIN_BRANCH}}`), hotfix PRs (into `{{MAIN_BRANCH}}`) and cascade PRs (`{{MAIN_BRANCH}}` into `{{DEV_BRANCH}}`) always use `--merge`. Squashing them makes the two branches diverge and turns the next release into a conflict.
<!-- TOGGLE:branching_model_gitflow END -->
- After merging: `--delete-branch` removes the remote branch, but the local one only when it is checked out. Run `git branch -D <name>` if it remains, then confirm with `git branch`.
<!-- TOGGLE:code_host_github START -->
- A PR closed unmerged for good loses its work branch on GitHub too, since GitHub deletes one by itself only on a merge: `gh pr close <n>`, then `git push origin --delete <branch>` in a call of its own. That leaves the local branch and any unpushed work alone, and the closed PR's Restore branch button brings the branch back. Never delete a long-lived branch this way, such as `{{MAIN_BRANCH}}` or a development, staging or kept release branch, whatever PR it was the head of. Leave a fork's branch alone too, and one that an open PR targets, since GitHub closes a PR whose base branch is deleted. `/close-session` finds the branches an earlier close left behind.
<!-- TOGGLE:code_host_github END -->
- Then, when Bindwright's helper is installed (`~/.bindwright/helper/node_modules/bindwright`, which setup installs), run `node "$HOME/.bindwright/helper/node_modules/bindwright/hooks/counts.mjs" send <repo root>` in the background. It sends nothing unless this computer turned on the anonymous review counts, and at most once in 24 hours, so a merge never waits on it.
<!-- TOGGLE:ci_checks START -->
- Re-run a failed CI workflow as a whole (or push again). Re-running only the failed job can leave a required check stuck.
<!-- TOGGLE:ci_checks END -->

---

## Pull requests

Write the body to a file and pass `--body-file <path>`. Inline bodies get truncated or mangled by the shell.

```
## What
<what the change does, outcome first, in a few plain sentences>

## Why
<the problem it solves, in a sentence or two>

## Notes (optional)
<non-obvious decisions, performance impact, manual steps>
```

No empty sections and no generic testing checklist. The body carries what the diff cannot show.

Write it the way a colleague explains the change to someone who has not seen it:

- Plain sentences joined with "so", "but", "since", one topic per paragraph. A list only for things a reader ticks off or picks from, such as steps or checks.
- Say what the change does for the person using it before naming a file, function or flag, and name one only where the reader has to go there.
- Numbers exact and inline: "from 12 s to 3 s", not "much faster".
- Say what is still open or was left out as plainly as what works.
- No hedging ("essentially", "basically"), no em dashes, no hype. The tone stays professional: no slang or swearing.

<!-- TOGGLE:pr_reviewers START -->

### Required reviewers

The base branch requires approvals from people. On `gh pr create`, pass `--reviewer <name>` for each name in `advanced.prReviewers` of `.bindwright/project.json` (a person's GitHub name, or `<org>/<team>` for a team). Merge only when `gh pr view <pr> --json reviewDecision` prints `APPROVED` and every check passes; while it prints `REVIEW_REQUIRED` or `CHANGES_REQUESTED`, wait, answer the review, and never try the merge first.
<!-- TOGGLE:pr_reviewers END -->

<!-- TOGGLE:github_actions START -->
<!-- TOGGLE:github_actions_routine_review START -->
Review tiers, the verdict rule and CI watching live in `review-tiers.md` and `token-efficiency.md`.
<!-- TOGGLE:github_actions_routine_review END -->
<!-- TOGGLE:github_actions_routine_review:off START -->
CI watching lives in `token-efficiency.md`.
<!-- TOGGLE:github_actions_routine_review:off END -->
<!-- TOGGLE:github_actions END -->

---
<!-- TOGGLE:code_host_local:off END -->

## Releases

`releases.md` holds how releases are numbered and tagged. It loads when a session reads a changelog or a file that carries the version (`VERSION`, `package.json`, `pyproject.toml` and the like); read it before cutting a release or bumping a version.
<!-- TOGGLE:changelog_fragments START -->
A PR that changes what users get puts its changelog entry in a file of its own under `changelog.d/`, never under `[Unreleased]` in `CHANGELOG.md`, and any other PR needs none; `releases.md` says how a release folds them in.
<!-- TOGGLE:changelog_fragments END -->
<!-- TOGGLE:code_host_local:off START -->
<!-- TOGGLE:branching_model_gitflow START -->
It also holds the cascade: after a release or hotfix merges into `{{MAIN_BRANCH}}`, a cascade PR carries it back into `{{DEV_BRANCH}}`, and the work is done only when that PR merges. Read it before cutting a hotfix too.
<!-- TOGGLE:github_actions START -->
<!-- TOGGLE:default_branch_is_dev:off START -->
A change to `.github/workflows/` starts on a `hotfix/<name>` branch from `{{MAIN_BRANCH}}`, never from `{{DEV_BRANCH}}`; `releases.md` says why, and names the one exception before a first release.
So does a change to the issue forms in `.github/ISSUE_TEMPLATE/`.
<!-- TOGGLE:default_branch_is_dev:off END -->
<!-- TOGGLE:github_actions END -->
<!-- TOGGLE:branching_model_gitflow END -->
<!-- TOGGLE:code_host_local:off END -->

## Dead code does not ship

<!-- TOGGLE:code_host_local START -->
Code with no remaining caller is deleted in the same save point that orphaned it. Check with the project's lint or dead-code tool, then judge the result: a symbol reached only through reflection, dependency injection, bindings or serialization is not dead. If a tool reports a false positive, record the exception where the tool reads it instead of silencing the tool.
<!-- TOGGLE:code_host_local END -->
<!-- TOGGLE:code_host_local:off START -->
Code with no remaining caller is deleted in the same PR that orphaned it. Check with the project's lint or dead-code tool, then judge the result: a symbol reached only through reflection, dependency injection, bindings or serialization is not dead. If a tool reports a false positive, record the exception where the tool reads it instead of silencing the tool.
<!-- TOGGLE:code_host_local:off END -->

## Definition of done

<!-- TOGGLE:ci_checks:off START -->
A feature is done when it works end to end in the running app, not when it compiles. Passing tests are necessary, not sufficient. When `.claude/skills/verify/SKILL.md` exists, run `/verify` before each commit of a change people can see or use.
<!-- TOGGLE:ci_checks:off END -->
<!-- TOGGLE:ci_checks START -->
A feature is done when it works end to end in the running app, not when it compiles. CI green is necessary, not sufficient. When `.claude/skills/verify/SKILL.md` exists, run `/verify` before each commit of a change people can see or use.
<!-- TOGGLE:ci_checks END -->

<!-- TOGGLE:precommit_hooks_scaffold START -->
---

## Pre-commit hooks

<!-- TOGGLE:precommit:lefthook START -->
Gate: **lefthook**, config `lefthook.yml`. Activate with `lefthook install`. On Windows that takes lefthook 2.2.4 or later: an older one cuts short every `run:` block that holds a double quote, so its commit message check refuses every commit. If `git config core.hooksPath` prints a folder, ask the user to run `git config --local core.hooksPath "$(cd "$(git rev-parse --git-common-dir)" && pwd -P)/hooks"` first (POSIX shell), then activate with `lefthook install --force`: lefthook writes its hooks into whatever folder that setting names, even on `lefthook run`, so a global one would replace the hooks of every repo that shares it. Lefthook 2 refuses a plain install while any such setting exists; `--force` installs into the local folder, while `--reset-hooks-path` would remove the global setting for every repo. With its own folder the repo no longer runs the global folder's hooks, so copy any it still needs (an indexer's sync, say) into its own `post-commit` or `post-checkout`.
<!-- TOGGLE:precommit:lefthook END -->
<!-- TOGGLE:precommit:husky START -->
Gate: **husky**, config `.husky/pre-commit`, `.husky/commit-msg` and `.husky/pre-push`, one file per git hook. Activate with `npm install --save-dev husky@9.1.7 && npm pkg set scripts.prepare=husky && npm run prepare`. A `core.hooksPath` that `git config core.hooksPath` prints needs no step: husky sets this repo's own (`.husky/_`), which overrides a global one.
<!-- TOGGLE:precommit:husky END -->
<!-- TOGGLE:precommit:pre-commit START -->
Gate: **pre-commit**, config `.pre-commit-config.yaml`. Activate with `pre-commit install`. It refuses to install while `git config core.hooksPath` prints anything, at any level; removing a global value changes every repo on the machine, so that is the user's call.
<!-- TOGGLE:precommit:pre-commit END -->
<!-- TOGGLE:precommit:simple-git-hooks START -->
Gate: **simple-git-hooks**, config `.simple-git-hooks.json`. Activate with `npx simple-git-hooks@2.14.0`. It installs into `.git/hooks` whatever `core.hooksPath` says, so if `git config core.hooksPath` prints a folder, ask the user to run `git config --local core.hooksPath "$(cd "$(git rev-parse --git-common-dir)" && pwd -P)/hooks"` (POSIX shell) so git looks there.
<!-- TOGGLE:precommit:simple-git-hooks END -->

Before each commit the hook runs the lint, the type check and, when it is on, the size check, and it checks the commit message; before each push it runs the tests. Do not bypass it with `--no-verify` or the manager's off switch; fix the failure.

After activating, make a commit the hook must refuse and confirm it is refused: a gate git never runs reports nothing.
<!-- TOGGLE:precommit_hooks_scaffold END -->
