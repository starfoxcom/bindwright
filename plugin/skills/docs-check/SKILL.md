---
name: docs-check
description: Check what this repo's docs say against its code, claim by claim, report the ones that are wrong or incomplete, and fix them on a yes.
disable-model-invocation: true
---

# /bindwright:docs-check

This skill picks claims out of the repo's living docs, reads the code behind each one, and reports the claims that no longer hold. `/close-session` only checks what its own session changed, so an older error stays until someone looks for it. Nothing changes without a yes.

It reads only until then. It runs nothing the docs name: a command is checked by reading what defines it.

## 1. Pick the docs

- Find the repo root with `git rev-parse --show-toplevel`. Outside a git repo, say the check works inside one, and stop.
- The living docs are the tracked `README.md`, `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`, `docs/` and `.claude/rules/`, and any other tracked Markdown file these link to. When `advanced.localOnly` in `.bindwright/project.json` is true, git does not track the assistant's files, so add `CLAUDE.md`, the files in `.claude/rules/` and the ones under `docs/` that `.bindwright/pristine.json` lists. A folder or file the user names replaces that list.
- Leave out dated records, which stay as written: released changelog entries, dated notes, decision records. Leave out generated docs and, where `.bindwright/pristine.json` holds a file's exact text, that file: it is Bindwright's own wording, so an error in it goes to `/bindwright:report`.

## 2. Pick the claims

List about 20 claims, or every one when the docs hold fewer. Take first what would mislead a reader who acts on it:

1. What the code does or refuses: a behaviour, a default, a limit, an order of steps, who may do what.
2. Commands, settings and numbers.
3. Lists that present themselves as complete: the supported formats, the settings, the steps, the folders.

Spread them over the docs, and start with the ones whose code changed most since the doc last did (`git log -1 --format=%cs -- <doc>`, then `git log --oneline --since=<that date> -- <the code it describes>`). For a doc git does not track, use the date its file last changed. Whether a named path exists is quick to check, but finds little: nearly all errors are in what a sentence says.

## 3. Check each one

- Find the code that decides the claim, with the project's code-research tool, and read it. A test, a comment or another doc is no proof.
- For a list, find where the code holds the full set, and look for what the list leaves out.
- Before calling a claim wrong, read the code a second time, looking for what would make the claim right: another caller, a setting, a platform, a later override. A claim that looks wrong at first often holds.
- What the code cannot settle, such as a plan, a price or another service's behaviour, is "not checked", with the reason.

## 4. Report

Say how many claims were checked, in which docs, and how many hold. Then one line for each that does not, the most misleading first:

- **Wrong:** the doc and line, what it says, what the code does, and the file and line that shows it.
- **Incomplete:** the list, and what it leaves out.
- **Not checked:** the claim and why.

A wording that means the same as the code is no finding.

## 5. Fix on a yes

Ask which to fix. The doc is usually what is stale, but sometimes the doc is right and the code has the bug: say so for each one, and put a code bug on the tracker instead of rewriting the doc to match it.

Then search the docs for every other place that says the same thing and fix those too, since a fix that leaves another doc saying the old thing is half done. Commit as the project's `git.md` says; a doc git does not track has nothing to commit.

With no errors found, say so, name what was not covered, and stop.
