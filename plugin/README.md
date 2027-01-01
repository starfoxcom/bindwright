# Bindwright

Bindwright sets a repo up for agentic coding: the rules, session skills, guard hooks and review workflows that fit the project, chosen from a few questions it asks in the session. It keeps them current afterwards without overwriting your own edits.

## Install

From the wrights marketplace (`starfoxcom/wrights`), which lists Bindwright and FindWright, in a Claude Code session:

```
/plugin install bindwright --marketplace starfoxcom/wrights
```

Then open a session in your project's folder and run `/bindwright:setup`. The first time, it installs Bindwright's helper, the part that runs on your computer (its setup engine, templates and scripts): the files attached to the plugin's GitHub release (one for Node, one for a computer with Python and no Node), checked against the SHA-256 the plugin pins, into `~/.bindwright/helper` for your user only, and says so in one line; `/bindwright:update` keeps the helper at the plugin's version.

## Use

- `/bindwright:setup` asks how you want to work and writes the setup into the repo you are in. Questions about your whole computer come only the first time; questions about the project come every time. Files the repo already has are staged for you to merge, never overwritten.
- `/bindwright:setup global` asks the computer questions again.
- `/bindwright:code-style` reads code you wrote by hand, in your local repos and your GitHub account, with your permission, and saves a short profile of how you write code, with the weak spots brought up to current practice, which every session then follows.
- `/bindwright:docs-check` picks claims out of your docs, reads the code behind each one, and lists the ones that are wrong or incomplete, to fix on a yes.
- `/bindwright:update` brings a set-up repo up to the plugin's current templates and keeps your edits.
- `/bindwright:remove` takes the setup back out of a repo and the extras out of your config folder, keeping every file you changed, and ends with how to uninstall the plugin; `/bindwright:remove computer` does only the config folder.
- `/bindwright:export` records which extras the team expects; `/bindwright:join` brings a teammate's machine in line after cloning.
- `/bindwright:local-runners` checks your computer and the repo's CI, recommends how many local CI runners to set up (or none), and installs the ones you pick.
- `/bindwright:review-trial` compares models for the repo's AI review on its own merged pull requests, within what your plan includes, shows the cost before anything runs, and recommends whether to change the review settings.
- `/bindwright:away` tells every Claude Code session on this computer that you have stepped away: each one finishes the work it can do without you, holds what needs you, and closes itself at a good stopping point instead of working on without end. `/bindwright:back` ends it and sums up what merged, what is held and which sessions closed. Through the `session-facts` mod, every prompt also says whether it came from your phone.

When a session starts with `/start-session`, a notice says at most once a day when the repo or the plugin is behind.

## Examples

- "Set this repo up for agentic coding." Runs `/bindwright:setup`: it asks about the project (language, how releases are numbered, whether pull requests get an AI review), shows every file it will write and every change outside the repo, and writes them on your yes.
- "Bring this repo's setup up to date." Runs `/bindwright:update`: it rebuilds the files from your saved answers with the current templates, keeps the edits you made, and stages any file where both changed the same lines for you to settle.
- "Something in the setup isn't working." Runs `/bindwright:doctor`: it checks the repo and the computer and says in plain words what is wrong and how to fix each thing, changing nothing without your yes.
- "Take Bindwright back out of this repo." Runs `/bindwright:remove`: it removes what setup wrote, keeps every file you changed, and ends with how to uninstall the plugin.

## What setup changes

Setup shows the full list before it writes anything, and writes nothing without your yes. In the repo, it writes the files you picked: rules and session skills under `.claude/`, guard hooks, and, for GitHub, the review workflows and their scripts under `.github/`.

Some of what you pick changes how Claude Code behaves in later sessions, which is the point of it, so each piece is asked one at a time:

- **Rules and session skills** in the repo, which Claude Code reads in every session there.
- **Guard hooks**, small scripts Claude Code runs before some commands, such as one that refuses a commit carrying an AI-attribution line.
- **Extras for your whole computer**, in `~/.claude`: global instructions in `CLAUDE.md`, a push guard for every project, a guard that checks what you write on public repos for your private names, session titles, the builder agent, a code-style profile, a plain reply style, and mods (small add-ons that show the time and context use, watch CI, keep the task list current and similar).
- **The code-search tool, FindWright**, a separate plugin from the same wrights marketplace, installed and set up by its own setup. Once it has indexed a repo, its hook sends searches there to its tools instead of Grep and Glob.

Outside those, setup asks whether to turn on Claude Code's auto-update for the wrights marketplace, off unless you say yes, and installs an update notice, so a session that starts while a newer Bindwright or FindWright is out says so once a day; `/bindwright:setup global` turns either off.

All of it is plain text you can read and edit. `/bindwright:remove` takes it back out, auto-update included, with two exceptions it names as it runs: FindWright stays, since other tools may use it (`/findwright:remove` takes it out), and so does the setting that turns on Claude Code's own task tools, which the tasks mod needs. The scripts come from the helper, which is installed from this plugin's own GitHub release and checked against the SHA-256 the plugin pins. When the plugin updates, the helper stays where it is until you run `/bindwright:update`, which installs the version the new plugin pins, checked the same way; until then `/start-session` says the helper is at another version than the plugin. Apart from the helper and FindWright, setup downloads nothing that changes how Claude Code behaves.

## Troubleshooting

- Run `/bindwright:doctor` first: it names what is wrong and how to fix it.
- When the doctor points at Bindwright itself, `/bindwright:report` drafts a bug report, takes out paths, names, emails and tokens, shows it to you in full, and files it on GitHub only on your yes.
- Questions and bugs also go to the issues at https://github.com/starfoxcom/bindwright/issues.

## Privacy

The plugin sends nothing about you or your code. It makes ten kinds of network call of its own:

- **The helper install**, a one-time set-up step you start: `/bindwright:setup` after your yes, and `/bindwright:update` when the plugin has moved to a new version or an install was cut short. No other command installs it; each one that needs a missing or older helper tells you to run one of those two. It downloads the helper file the plugin pins from the plugin's release at `github.com/starfoxcom/bindwright/releases` and checks it against the SHA-256 the plugin pins. Nothing downloads or installs the helper at session start or from a hook.
- **A hook manager**, only when setup's plan adds commit checks, the repo uses that manager and its program is missing, or on Windows is a lefthook older than 2.2.4 (Scoop's upgrade brings its current version, which can be newer), after your yes: lefthook 2.3.2 from npm (`lefthook`), Scoop, WinGet (`evilmartians.lefthook`) or Homebrew (the formula's current version, which can be newer), or pre-commit 4.7.0 from PyPI through pipx or pip.
- **The size check's tool**, only when setup's plan keeps the code-size check, Python is in place and lizard is missing, after your yes to the plan: lizard 1.24.3 from PyPI, through pip into your user folder, or into setup's own environment (`~/.bindwright/size-check-venv`) when the system manages that Python. Turn the code-size check off in the plan to skip it.
- **The version check** (the helper's `hooks/notice.mjs`) reads the wrights marketplace file once a day, `https://raw.githubusercontent.com/starfoxcom/wrights/main/.claude-plugin/marketplace.json`, for the Bindwright version it pins.
- **The update notice** (the hook `~/.claude/hooks/update-notice.py`, which setup installs), once a day, starts a background copy of itself that reads the same marketplace file for the versions it pins of the wrights plugins this computer has; nothing about you or your code is sent. `/bindwright:setup global` turns it off.
- **The tool release check** (the helper's `hooks/tool-versions.mjs`), when setup or `/bindwright:doctor` runs, reads the newest release numbers of the tools this computer has: Node from `nodejs.org` and its release schedule from `raw.githubusercontent.com`, Git for Windows, the GitHub CLI and uv from GitHub's API, and the Claude Code CLI from the npm registry.
- **The live site check** (the helper's `hooks/live-files.mjs`), when `/bindwright:doctor` runs, the folder your site is published from holds `bindwright-proof.txt` and you say the site is yours to check, asks the site for that file and, only when the text matches, for 15 fixed paths that must never be public, such as `/.env`. The doctor writes the file only after your yes; delete it to stop the check.
- **The private words guard** (the hook `~/.claude/hooks/private-words.py`), only when you say yes to it at setup and a word from your list turns up in text about to go to a GitHub repo, or that text is in a file it cannot read before the command runs, asks `api.github.com` without signing in whether that repo is public, and each other repo the write may go to. It sends a repo's owner and name and nothing else, never the text or your list, and keeps the answer for an hour; an older one can still refuse a write, never let one through. An empty list stops it, and `/bindwright:setup global` turns the guard off.
- **The shared runner update** (the helper's `hooks/runner-share.sh`), only when you let `/bindwright:local-runners` give the Linux runners one shared program, which turns on a daily systemd timer that runs with no session open: it asks `api.github.com` for the newest release of GitHub's runner and, when that is new, downloads it from `github.com`; nothing about you or the repo is sent. To stop it, give each runner its own program again (`runner-share.sh detach <folder>...`), then run `systemctl disable --now ci-runner-update.timer`. Remove each runner that is to stay and register it again without `--disableupdate`, since GitHub gives no job to one that is a month behind.
- **Review counts** (the helper's `hooks/counts.mjs`) are off unless you say yes at setup. Then, once a day, each project you picked sends a random id, a project kind, eleven numbers (review counts, red review rounds, rebuilds and dropped pull requests), the time span they cover and whether they come from local review rounds or from CI reviews to `https://bindwright-counter.starfoxcom.workers.dev`, a Cloudflare Worker that also keeps the country Cloudflare reads from the connection. To count, it reads your own merged pull requests, and those closed without merging that carry a `dropped:` label, with the GitHub CLI already on your computer; nothing else leaves your computer, your code included.

Setup itself may run the install commands you approve (Git, Node or Python) and `gh` commands on your repo when you pick GitHub features. `/bindwright:doctor` reads settings from GitHub with your own `gh` login, among them whether the board and the repo are public, where GitHub Pages builds the site from and, where the review gate is set up, the names of the repo's Actions secrets, never their values. `/bindwright:code-style`, when you say yes to reading your GitHub account, lists your repos with that login and clones the ones it reads into a temporary folder. The full list of these reads, and of every network call, is in the [README](https://github.com/starfoxcom/bindwright#privacy).

## Needs

Claude Code 2.1.295 or later, Git, and Node 18 or Python 3.8 or later to run the helper; setup says what is missing and how to install it on your system. The optional extras (global instructions, a push guard for every project, a private words guard, session titles, the builder agent, a code-style profile, a plain reply style and mods for `~/.claude`) are each asked once with a yes or no, and the work language (English or Spanish) once too, all saved in `~/.claude/bindwright/settings.json`. Outside the repo, nothing changes without a yes except one thing that keeps you told about new versions: setup installs the update notice, a hook that says when a session starts that a newer Bindwright or FindWright is out (`/bindwright:setup global` turns it off). Auto-update for the wrights marketplace is on only after your yes at setup; a computer where an earlier setup turned it on without asking keeps it on until `/bindwright:setup global` asks again. The helper moves to a new version only when you run `/bindwright:update` or `/bindwright:setup`, never at session start or from a hook.

## License

The plugin is MIT. The files setup writes into your project are MIT-0, so you owe no credit for them.

Bindwright works with Claude Code. It is not made by, endorsed by or affiliated with Anthropic.

Page: https://starfoxcom.github.io/bindwright/
