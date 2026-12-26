# CLAUDE.md — Bindwright

This repo is Bindwright itself, and it runs on its own setup. `.claude/rules/` is the bind the engine renders from `_core/project-template/.claude/rules/` with this project's answers in `.bindwright/project.json`, exactly what a downstream project gets. The canonical templates live only in `_core/`.

After a change in `_core/`, re-bind with `node engine/cli.js --update .` (the same three-way merge `/bindwright:update` runs, against `.bindwright/pristine.json`) and commit the result with it. Two hand tunes stay on top of the render: `code-size.md` lists only JavaScript and Python, and `collaboration.md` § Who reviews describes the solo-maintainer gate. `guard-hooks.md` and `templates.md` are this repo's own, with no template behind them: the first loads when a session opens a guard hook or its tests, the second when it opens a file under `_core/project-template/`. `.claude/hooks/release-pin.py` is this repo's own too: it refuses `git tag` and `gh release create` for the version in `VERSION` until the wrights marketplace on main pins that release. So is `.claude/hooks/attribution-chars.py`: it refuses a commit message or PR title or body with a character the `No AI attribution` check refuses, by the rule in `.github/scripts/attribution_chars.py`.

## Project overview

**Bindwright** is an open-source Claude Code plugin: `/bindwright:setup` asks a few questions and writes the setup that fits the project. A landing page on GitHub Pages explains and installs it.

- **Live page:** `page/`, deployed at https://starfoxcom.github.io/bindwright/ (the root `index.html` redirects there). Hand-authored, no build step.
- **Templates:** `_core/`. **Bind engine:** `engine/`, run by the plugin (`plugin/`) and by the page's file preview.
- **Versioning:** SemVer, in `VERSION` and `CHANGELOG.md`; `.claude/rules/releases.md` holds the release flow. A PR that changes what users get puts its changelog entry in a file of its own under `changelog.d/` (its `README.md` holds the format), never under `[Unreleased]`, so parallel PRs and cascades never conflict there. A release bump runs `python .github/scripts/changelog_compile.py vX.Y.Z <date> --description "<one sentence>"`, which folds the fragments into the dated section and opens it with that sentence, then sets `VERSION` and the version on line 2 of `.bindwright/pristine.json`, then runs `node tools/page_languages.mjs`, which stamps every page footer from `VERSION` and rebuilds the changelog page from `CHANGELOG.md`; the page files are never edited by hand for it. Each release section opens with a one-sentence description of the release, which the changelog page shows and its tests require. Each mod under `_core/global-template/mods/` also carries its own SemVer in `.claude-plugin/plugin.json`, raised in the PR that changes its code and sized the same way (`tools/mod_version_check.py` fails a PR that forgets, and one whose new changelog entry cites a mod at another version than its manifest); the plugin's skills ship inside the plugin and take its version.

## Review discipline: strict, because the bundle ships to every user

Downstream projects install these templates verbatim, so a malicious change landing on `main` would reach every future bind. The rules in `review-tiers.md` and `collaboration.md` apply with extra strictness:

- Required checks on `main` and `develop`: `Review gate` and `No AI attribution`; on `develop` also `Engine and hook tests` and `Mod tests`, which run on every PR. Zero required approvals, and no bypass actors: nobody, admins included, merges past the gates. Never `gh pr merge --admin`; `BLOCKED` means find and fix the cause.
- The deep review fires by itself on any PR touching `_core/` (its hooks included) or `engine/`, the surfaces with the widest reach.
- Our own PRs merge on green without waiting for the maintainer. A PR carrying a commit from outside our sessions also needs the maintainer's read of its whole diff.
- A PR that edits `.github/workflows/claude-code-review.yml` holds only what `.claude/rules/review-workflow.md` allows in it, and merges as that file says.
- `.claude/` and any `CLAUDE.md`, `AGENTS.md` or `REVIEW.md` always get a review, even in an otherwise docs-only PR.

The live `claude-code-review.yml` and `claude.yml` are the resolved bind of `_core/project-template/.github/workflows/*.yml.template`.

## Session ritual

`/start-session`, `/close-session` and `/find` live in `.claude/skills/`. Work state lives on the GitHub board (`starfoxcom/6`) and in each issue's `### Current state` (`.claude/rules/tracker.md`); `/close-session` also rewrites the git-ignored `.bindwright/handoff.md`. This repo's extra steps (the review gate's `--check` at session start) are in `.bindwright/session-steps.md`.

## Cloud sessions

A session in the cloud (Claude Code on the web, where `CLAUDE_CODE_REMOTE` is `true`) works in a fresh clone of this repo, so it gets only what the repo holds.

- It keeps this file, `.claude/rules/`, `.claude/skills/`, and, in a session with this repo alone, the hooks and the `deny` and `ask` permission rules in `.claude/settings.json`. Its `allow` rules need workspace trust, which a cloud session hosted by Anthropic does not give, so more commands ask first there.
- It loses what this computer's `~/.claude` adds: the mods, personal instructions and memory.
- In a session with this repo alone, the guard hooks run from the repo's own copies, and before the session ends a turn it runs the lint, type check and test commands listed in `.claude/stop-checks.txt`; a failure sends it back to fix them. A session with several repositories runs neither. A lint, type check or test command added to the project later goes in that file too, unless it cannot run on Linux.
- Run the lint, type check and tests before each commit there.

A thread in a claude.ai Project that reads this repo loads this file and the `.claude/rules/` files without a `paths:` header, but runs no hooks and applies no permission rules, so run the lint, type check and tests by hand there too.

## Repo layout

```
page/        the live page          engine/   the bind engine
plugin/      the plugin's skills    helper/   the helper package's scripts
_core/       project-template/ (lands in a user's repo), global-template/ (lands in ~/.claude), licenses/
counter/     the review-counts worker (Cloudflare)
tools/       packing, page and release scripts, and the guard-hook tests
docs/        maintainer docs        .github/  workflows, gate scripts, review guide
```

## Project conventions

- All code and prose in English.
- The page is plain HTML, CSS and JavaScript modules: no build step, no minification, readable in dev tools. OKLCH for colour; Hubot Sans and Fragment Mono from Google Fonts via `<link>`. No npm or bundling on the page.
