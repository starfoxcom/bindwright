# CLAUDE.md

Guidance for Claude Code in this repository. Rules in `.claude/rules/` load on their own; this file holds what they do not.

## Project

**{{PROJECT_NAME}}**: {{ONE_LINE_DESCRIPTION}}

- **Stack:** {{LANGUAGE_AND_FRAMEWORK}}
- **Repo:** {{REPO_URL}}
<!-- TOGGLE:code_host_local START -->
- **Save points:** each piece of work that works is a commit on `{{MAIN_BRANCH}}`, and the project lives only on this computer. See `.claude/rules/git.md`.
<!-- TOGGLE:code_host_local END -->
<!-- TOGGLE:code_host_local:off START -->
<!-- TOGGLE:branching_model_gitflow START -->
- **Branches:** `{{MAIN_BRANCH}}` holds tagged releases; `{{DEV_BRANCH}}` is where work lands. See `.claude/rules/git.md`.
<!-- TOGGLE:branching_model_gitflow END -->
<!-- TOGGLE:branching_model_trunk START -->
- **Branches:** short-lived branches merge into `{{MAIN_BRANCH}}`; release commits are tagged. See `.claude/rules/git.md`.
<!-- TOGGLE:branching_model_trunk END -->
<!-- TOGGLE:code_host_local:off END -->
- **Commands:** lint `{{LINT_COMMAND}}`, type check `{{TYPECHECK_COMMAND}}`, test `{{TEST_COMMAND}}`.

<!-- TOGGLE:tracker:github START -->
Work is tracked in GitHub issues: `.claude/rules/tracker.md` says where each item's state lives and how to read and update it.
<!-- TOGGLE:roadmap START -->
The order the work goes in is `ROADMAP.md`, one milestone at a time.
<!-- TOGGLE:roadmap END -->
<!-- TOGGLE:tracker:github END -->
<!-- TOGGLE:tracker:file START -->
<!-- TOGGLE:code_host_local START -->
Work is planned in `ROADMAP.md` (Now, Next, Later, one line per item with its id). `/close-session` keeps it current and `/start-session` reads it.
<!-- TOGGLE:code_host_local END -->
<!-- TOGGLE:code_host_local:off START -->
Work is planned in `ROADMAP.md` (Now, Next, Later, one line per item with its id). `/close-session` keeps it current; `/start-session` checks it against git.
<!-- TOGGLE:code_host_local:off END -->
<!-- TOGGLE:tracker:file END -->

## Language

- Talk to me in **{{CONVERSATION_LANGUAGE}}**.
- Code, comments, identifiers and technical docs are in **{{CODE_LANGUAGE}}**. User-visible strings go through the localization layer when the project has one.

## Sessions

- **Start:** `/start-session` reads the current state, proposes a plan and waits for approval before changing code.
<!-- TOGGLE:code_host_local START -->
- **End:** `/close-session` checks what is really finished and makes the save point.
<!-- TOGGLE:code_host_local END -->
<!-- TOGGLE:code_host_local:off START -->
- **End:** `/close-session` checks what is really finished, commits, and opens or merges the PR.
<!-- TOGGLE:code_host_local:off END -->

<!-- TOGGLE:code_host_github START -->
<!-- TOGGLE:assistant_files_local:off START -->
## Cloud sessions

A session in the cloud (Claude Code on the web, where `CLAUDE_CODE_REMOTE` is `true`) works in a fresh clone of this repo, so it gets only what the repo holds.

- It keeps this file, `.claude/rules/`, `.claude/skills/`, and, in a session with this repo alone, the hooks and the `deny` and `ask` permission rules in `.claude/settings.json`. Its `allow` rules need workspace trust, which a cloud session hosted by Anthropic does not give, so more commands ask first there.
- It loses what this computer's `~/.claude` adds: the mods, personal instructions and memory.
<!-- TOGGLE:guard_hooks_repo START -->
- In a session with this repo alone, the guard hooks run from the repo's own copies, and before the session ends a turn it runs the lint, type check and test commands listed in `.claude/stop-checks.txt`; a failure sends it back to fix them. A session with several repositories runs neither. A lint, type check or test command added to the project later goes in that file too, unless it cannot run on Linux.
<!-- TOGGLE:guard_hooks_repo END -->
<!-- TOGGLE:guard_hooks_repo:off START -->
- The guard hooks live only on this computer, so none of them run there.
<!-- TOGGLE:guard_hooks_repo:off END -->
<!-- TOGGLE:precommit_hooks_scaffold START -->
- The pre-commit gate runs only once activated, which a fresh clone is not unless the cloud environment's setup script does it.
<!-- TOGGLE:precommit_hooks_scaffold END -->
- Run the lint, type check and tests before each commit there.

A thread in a claude.ai Project that reads this repo loads this file and the `.claude/rules/` files without a `paths:` header, but runs no hooks and applies no permission rules, so run the lint, type check and tests by hand there too.

<!-- TOGGLE:assistant_files_local:off END -->
<!-- TOGGLE:code_host_github END -->
<!-- TOGGLE:memory_system START -->
## Memory

Each memory entry carries the date it was written or last confirmed (`written:`) and where it came from (`source:`) in its front matter, so the monthly pruning pass can find the stale ones.
<!-- TOGGLE:memory_system END -->
