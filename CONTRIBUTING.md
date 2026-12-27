# Contributing

Thanks for considering a contribution. This project is solo-maintained on a best-effort basis — open issues and PRs are read but may not be answered immediately.

## Before opening a PR

- **Open an issue first** for anything bigger than a typo or one-file fix. Five minutes of "is this in scope?" saves both of us an afternoon.
- **Branch from `develop`, not `main`.** This project uses Gitflow. `main` holds tagged releases only; all in-flight work lives on `develop`. Your PR should target `develop` as its base — `gh pr create --base develop`. PRs to `main` are reserved for release / hotfix branches owned by the maintainer.
- **Atomic commits.** One logical change per commit. Format: `<type>(<scope>): <imperative description>` — same convention the templates themselves teach.
- **No AI-attribution markers** in commit messages, PR titles, or PR bodies. No `Co-Authored-By: Claude`, no `Generated with Claude Code` footer, no links to `claude.com`/`claude.ai`/`anthropic.com` in commit metadata. The discipline is the work; the tool is a detail.
- **Defaults are a decision.** A changed default answer (`engine/model.js`, and its Python twin `engine/model.py`) says why in the PR, and the settings page (`page/settings-data.js`) shows the new default.

## What review looks like

This project ships templates that downstream users install verbatim into their own repos — a malicious or buggy PR landing on `main` could ship harmful code to every future bind. The review surface is load-bearing, so the AI reviews below cover your PRs and mine alike, and an outside PR also gets my own read:

1. **AI routine review.** A Claude-powered workflow auto-fires on every PR open / synchronize. It posts a binary 🔴 / 🟢 verdict comment. 🔴 blocks merge. There are no "minor non-blocking" findings: a problem your PR causes blocks it, and one that was there before becomes its own issue.
2. **Auto-deep-review** on high-blast-radius diffs (anything touching `_core/` or `engine/`). A second AI pass from Opus, same binary verdict rule. The routine reviewer applies the `needs-deep-review` label automatically.
3. **Maintainer review, for outside PRs.** I read the AI verdict, then your whole diff, and nothing from outside merges before that, whatever the AI said. The AI catches the mechanical stuff, I catch the contextual stuff and the supply-chain-risk stuff. My own PRs merge once the AI reviews and every required check are green, with no separate approval.

What that means for you as a contributor:
- Make your diff small and obvious. Big speculative PRs get pushed back not because they're bad but because they're unreviewable in the time I can give them.
- If the AI flags something on your PR, address it before pinging me. I'll read the verdict before the diff.
- If you genuinely disagree with a 🔴 verdict, explain why in a PR comment — both for me and so the next reviewer of similar work knows the reasoning.

## What's in scope

- Bug fixes in the bind engine (`engine/`), the plugin (`plugin/`) or the page (`page/`).
- Typos, broken links, factual corrections in any of the `.md` files.
- New settings that codify a discipline the maintainer has already adopted in their own projects. Speculative discipline additions get pushed back; *receipts*-backed proposals get serious consideration.
- New project shapes the setup questions do not cover yet. Open an issue first.
- Documentation improvements, especially in `plugin/skills/setup/SKILL.md`, which Claude reads verbatim.

## What's out of scope

- Renaming existing settings. Set-up projects save their answers by key in `.bindwright/project.json`.
- Reformatting / restyling the HTML page beyond bug fixes — the design is a deliberate aesthetic commit. Discuss in an issue if you have a strong opinion.
- Telemetry or analytics that are on by default. The page runs entirely in the browser, and anything the plugin sends is opt-in.

## Local development

The page lives in `page/`: plain HTML, CSS and JavaScript modules, no build step. Some notes:

- **Serve it, don't open it from `file://`.** The file preview fetches the template files, which `file://` blocks. Run `python -m http.server 8080` from the repo root and open `http://localhost:8080/page/`.
- **The file preview is the real engine.** `page/files.js` runs `engine/bind.js` on the files in `_core/`, so a template change shows up there as it will in a bind.
- **English text lives in the HTML.** Every other language has a dictionary in `page/i18n/`; after changing English text, add the key to each one and regenerate the translated pages with `node tools/page_languages.mjs`.
- **Tests:** `node --test engine/test/page-*.test.js`.

## Versioning

Bindwright follows [SemVer](https://semver.org/). A release's size comes from what its users have to do:

- **Major:** a user must act, or something they type or rely on stops working: a command or skill renamed or removed with no old name kept, a setup answer or file format that needs migrating, a tool swapped for another, a raised minimum CLI, Node or Python version. Each such entry goes under `### Breaking` in the changelog, saying what to do.
- **Minor:** new features, or changed defaults that keep everything working (`### Added`, `### Changed`).
- **Patch:** fixes only (`### Fixed`, `### Security`).

A rename keeps the old name working for one major where it can, so the change lands as a minor and the removal as the next major. `engine/test/releases.test.js` checks every release from v3.5.0 on against these rules.

## Releasing a new version

Maintainer-only. Follows Gitflow:

1. Read every changelog fragment in `changelog.d/`, and any entry left under `[Unreleased]` in `CHANGELOG.md`, against § Versioning: anything a user must act on moves under `### Breaking`. The sections then set the version: `### Breaking` makes it a major, `### Added` or `### Changed` a minor, only `### Fixed` or `### Security` a patch.
2. Branch `release/vX.Y.Z` from `develop` and bump `VERSION` (e.g. `v2.1.0`).
3. Run `python .github/scripts/changelog_compile.py vX.Y.Z <YYYY-MM-DD> --description "<one sentence>"`: it folds every fragment and every `[Unreleased]` entry into a dated `[vX.Y.Z]` section of `CHANGELOG.md`, deletes the fragments, and writes the description as the first paragraph of the section. Write that sentence in words a user understands, saying what the release gives them; the changelog page shows it, and its tests fail a release without one. Then run `node engine/cli.js --update .` so this repo's own bind record (`.bindwright/pristine.json`) carries the new version; otherwise `/bindwright:doctor` reports the repo as behind. Then run `node tools/page_languages.mjs`, so every page's footer names the new version and links its notes, and the changelog page is rebuilt from `CHANGELOG.md`.
4. Commit, then run `python tools/pack_plugin.py --marketplace`: it prints Bindwright's entry for the wrights marketplace, with the SHA-256 of the plugin zip built from that commit, so the branch takes no commit after it.

   A change that has to join after step 3 goes in by doing these steps again, since the script refuses a version the changelog already has, and an entry folded in by hand can land in another place than the script gives it. First undo every commit on the release branch that steps 2 to 4 or a rewording of the section after them made and that is not undone yet, newest first, with `git revert --no-edit <commit>`. Any other commit, such as a fix, stays. Then run `git fetch origin` and `git merge origin/develop`, and size the version again with that change included (step 1). When it needs a larger one, go on from this branch under the new name (`git checkout -b release/vX.Y.Z`), so nothing made on it is lost, and close the old branch's PR. Then bump `VERSION` and repeat steps 3 and 4. Put a rewording back right after the script has run, since the changelog page and the zip are built from it. The zip's SHA-256 changes, so step 6 takes the new one.
5. Open PR `release/vX.Y.Z → main` and merge with `--merge` once the gate is green and every other required check passes (a true merge commit, so the tag's files match the pin).
6. Bump Bindwright's entry in the `starfoxcom/wrights` marketplace (`.claude-plugin/marketplace.json` there) to the version, the release zip URL and the SHA-256 from step 4, in a wrights PR, and merge it. That marketplace is the one installs follow, and step 7 checks the zip against it.
7. Tag `vX.Y.Z` on the merge commit, push the tag, and publish a GitHub release from it (`gh release create vX.Y.Z --notes-file <file>`). In a Claude Code session, this repo's `release-pin` hook refuses the tag and the release until the wrights marketplace on main pins this version. `release-plugin.yml` rebuilds the zip and the helper files (`bindwright-X.Y.Z.tgz` and `bindwright-X.Y.Z-py3-none-any.whl`, whose SHA-256 the zip's `helper.json` pins) from the tag, refuses them if the zip's SHA-256 differs from the pin in the wrights marketplace, attaches all three to the release and updates the `plugin` branch the plugin directory follows. While the repository variable `DIRECTORY_HOLD` is set, the `plugin` branch stays where it is, since each push the directory finds restarts its review of the version waiting there; delete the variable (`gh variable delete DIRECTORY_HOLD`) once that version is live. If it refuses, fix the pin in a wrights PR and run it again for the same release (`gh workflow run release-plugin.yml -f tag=vX.Y.Z`); never move a published tag. Never build or attach a zip by hand.
8. Cascade `main` into `develop` (`.claude/rules/releases.md` § Cascade). Pages redeploys from `main` on its own.

## Code of conduct

Be kind, be specific, assume the other person has a good reason. Mean comments are deleted without notice.
