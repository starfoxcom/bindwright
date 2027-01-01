<p align="center"><img src="assets/icon.svg" width="96" alt=""></p>

# Bindwright

> **Live: [starfoxcom.github.io/bindwright](https://starfoxcom.github.io/bindwright/)**
>
> A Claude Code plugin that writes the files Claude Code reads about your project, so it knows how you work from the first message.

---

## What it does

`/bindwright:setup` asks a few questions in the session and writes the setup that fits the project: rules Claude Code reads at the start of every session, session skills that start with a plan and end with a hand-off, guard hooks that block force pushes and AI attribution, and CI workflows that put an AI review on every pull request. Questions about your computer come once; questions about the project come in every project. Files the repo already has are staged for you to merge, never overwritten.

Each rule here came from a real cost in a real project: the page's "What it caught in real projects" section shows the numbers and the mistakes that became rules. The models the CI review runs were picked the same way, by head-to-head trials on saved pull requests: [docs/review-model-trials.md](docs/review-model-trials.md) has the method, every result and the reason for each pick, along with the trial that chose the model this repo's own day-to-day work runs on.

## Install

From the wrights marketplace (`starfoxcom/wrights`), which lists Bindwright and FindWright, in Claude Code, once per computer:

```
/plugin install bindwright --marketplace starfoxcom/wrights
```

In the Claude desktop app, from the marketplace, where `/plugin` does not run:

1. Open the Code tab and start a new session in your project's folder.
2. Paste this and send it. Wait until Claude says it is done.

   ```
   Install the Bindwright plugin: run claude plugin install bindwright --marketplace starfoxcom/wrights in the shell. If claude is not found, add the marketplace named wrights (a github source, repo starfoxcom/wrights) under extraKnownMarketplaces and "bindwright@wrights": true under enabledPlugins in ~/.claude/settings.json, keeping the rest.
   ```

3. Start another new session in the same folder, so the plugin loads, and run `/bindwright:setup`. If it is not there yet, give it a minute and start one more.

Installing needs nothing else. Setup needs Claude Code 2.1.295 or later, Git, and Node 18 or Python 3.8 or later; it says what is missing and offers to install it. The first time, it also installs Bindwright's helper, the part that runs on your computer (the setup engine, the templates and the scripts), from the files attached to the plugin's GitHub release, checked against the SHA-256 the plugin pins, into `~/.bindwright/helper` for your user only. Then, in each project, open Claude Code in the project's folder and run:

```
/bindwright:setup
```

The page's Install section says what each command changes on your computer and in the project; [plugin/README.md](plugin/README.md) lists the plugin's other commands.

## Remove

In each set-up project, run `/bindwright:remove`. It takes out the files setup wrote there and the extras it added to your config folder, keeps every file you changed unless you say otherwise, and ends with how to uninstall the plugin. `/bindwright:remove computer` does only the config folder part. Nothing is committed until you say so.

## Repo layout

```
bindwright/
├── index.html              ← redirects the GitHub Pages root to page/
├── page/                   ← the live page (plain HTML, CSS and JS, no build step)
├── engine/                 ← the bind engine the helper and the page's file preview run
├── plugin/                 ← the Claude Code plugin (/bindwright:setup): skills only
├── helper/                 ← the helper package's own files (its scripts and npm page)
├── _core/                  ← canonical templates (source of truth)
│   ├── project-template/   ← lands in your project root
│   ├── global-template/    ← lands in ~/.claude
│   └── licenses/           ← LICENSE template variants
├── counter/                ← the worker that adds up the opt-in review counts
├── tools/                  ← packing, page generation and the evidence counts
├── docs/                   ← maintainer guides, model trials, plans and research
├── README.md               ← this file
├── CHANGELOG.md            ← version history
├── CONTRIBUTING.md         ← how to PR / what's in scope
├── LICENSE                 ← MIT
└── VERSION                 ← current version
```

## Versioning

[SemVer](https://semver.org/), sized by what users must do: [CONTRIBUTING.md § Versioning](CONTRIBUTING.md#versioning) holds the rule. See [CHANGELOG.md](CHANGELOG.md) for what shipped when.

## Privacy

The plugin writes only into the project you run it in and, for the extras you say yes to, into `~/.claude`, with one thing it turns on without asking: the update notice, a session-start hook (`~/.claude/hooks/update-notice.py`) that says when a newer Bindwright or FindWright is out and keeps its cache in `~/.claude/bindwright/update-notice.json`, with a marker file for the day it last asked the network beside it; `/bindwright:setup global` turns it off. Claude Code's auto-update for the wrights marketplace (`extraKnownMarketplaces.wrights.autoUpdate` in `~/.claude/settings.json`) is off unless you say yes at setup. The page is static HTML and JavaScript on GitHub Pages, with no cookies and no analytics; its file preview runs the bind engine in your browser. Every network call either makes:

| Call | What it sends | When | How to stop it |
|---|---|---|---|
| Helper install | A download of the helper file the plugin pins, from the plugin's release on `github.com`; nothing about you or the repo | Only when you run setup (after your yes) or `/bindwright:update` while the helper is missing, at another version than the plugin pins or left unfinished by an install cut short; no other command installs it, and nothing does at session start or from a hook | Answer no; setup then stops |
| Hook manager | A download of lefthook 2.3.2 (from npm, Scoop or WinGet, or Homebrew's current formula) or pre-commit 4.7.0 (from PyPI, through pipx or pip); nothing about you or the repo | Only when setup's plan adds commit checks, the repo uses that manager and its program is missing, or on Windows is a lefthook older than 2.2.4 (Scoop's upgrade brings its current version), after your yes | Answer no to the commit checks |
| Size check tool | A download of lizard 1.24.3 from PyPI, through pip into your user folder, or into setup's own environment (`~/.bindwright/size-check-venv`) when the system manages that Python; nothing about you or the repo | Only when setup's plan keeps the code-size check, Python is in place and lizard is missing, after your yes to the plan | Turn the code-size check off in setup's plan |
| Plugin version check | A plain request for the wrights marketplace file, which names the released versions, from `raw.githubusercontent.com`; nothing about you or the repo | At most once a day, when `/start-session` runs | Disable the plugin (`/plugin`) |
| Update notice | The same plain request for the wrights marketplace file, from a background copy of the hook; nothing about you or the repo | At most once a day, at a session start, on a computer with a wrights plugin installed | `/bindwright:setup global` |
| Tool release check | Plain requests for the newest release numbers of Node (`nodejs.org`, and its release schedule from `raw.githubusercontent.com`), Git for Windows, the GitHub CLI and uv (`api.github.com`) and the Claude Code CLI (`registry.npmjs.org`), only for the tools this computer has; nothing about you or the repo | When setup or `/bindwright:doctor` runs | Nothing to stop: it sends nothing about you |
| Live site check | Plain requests to the site address you confirm: for the proof file, and only when the site serves the same text as your copy, for 15 fixed paths; nothing about you or the repo | When `/bindwright:doctor` runs and the folder your site is published from holds `bindwright-proof.txt`, which it writes only after your yes, and you say the site is yours to check | Say no, or delete `bindwright-proof.txt` |
| Private words guard, opt-in | A plain, signed-out request to `api.github.com` for each repo a write goes to or may go to, which names its owner and name and nothing else; never the text or your list | When a word from your list turns up in text about to go to a GitHub repo, or that text is in a file the guard cannot read before the command runs, unless the answer for that repo is less than an hour old; only after a yes at setup | Empty `~/.bindwright/private-words.txt`, or `/bindwright:setup global` |
| Shared runner update, opt-in | A plain request to `api.github.com` for the newest release of GitHub's runner and, when that is new, its download from `github.com`; nothing about you or the repo | Once a day, from a systemd timer that runs with no session open, and when you run the script's `update`, on a Linux computer where you let `/bindwright:local-runners` give the runners one shared program | Give each runner its own program again (`runner-share.sh detach <folder>...`), then `systemctl disable --now ci-runner-update.timer`. Remove each runner that is to stay and register it again without `--disableupdate`, since GitHub gives no job to one that is a month behind |
| Review counts, opt-in | A random project id, the project kind you picked, and eleven numbers: your merged pull requests that the AI review checked, caught a problem in, sent to a deeper review, held back 3 or more rounds, and merged, the red review rounds summed over them, how many of the merged ones rebuilt a PR dropped after 10 red rounds (and of those, how many were held back at least once, and 3 or more rounds), and your pull requests closed without merging that carry the `dropped: no fix` or `dropped: not needed` label, with the start and end time of the span they cover, and whether they come from local review rounds or from CI reviews. The first send covers the project's past pull requests; a history past 500 goes out in daily batches only if you say yes. A project with local review on is the exception: its counts start at its first recorded review round, so its past pull requests are never sent. Cloudflare sees your IP address for its rate limiter; the counter never stores it, only the country Cloudflare reads from it, and publishes just how many projects each country has ([`counter/`](counter/README.md)) | At most once a day per set-up repo, only after a yes at setup | `/bindwright:setup global`, or `node ~/.bindwright/helper/node_modules/bindwright/hooks/counts.mjs share off` |
| GitHub, through your own `gh` login | The counts read your merged pull requests (their review comments, labels and body, and in a project with local review on their head commit and merge time) and your pull requests closed without merging that carry a `dropped:` label (in a project with local review on, with their close time); setup and `/bindwright:code-style` read and create what you ask for (repos, boards, issues); the private words guard's look back reads the issues, pull requests, comments, reviews and releases of the repo you name, old versions included, and compares them with your list on your computer; `/bindwright:doctor` reads whether the board and the repo are public, the public roadmap's repo, where GitHub Pages builds the site from, the site's address and, where the review gate is set up, what its check needs: the names of the repo's Actions secrets (never their values), the 100 newest issue and pull request comments and the apps installed in your organization (both to see whether the Claude app is in place), the review label, the merge settings, the branches and their rules, and the gate's files on the default branch | When that step runs | Answer no to the step; the doctor reads only when you run it |
| FindWright, when you pick it | Setup installs the FindWright plugin from `github.com`; FindWright's own setup then downloads its helper and meaning model, as its README lists; nothing about you or the repo | When setup runs, after your yes | Pick another code-search tool |
| The page | Reads the community totals from the counter, and its fonts from Google Fonts | On page load | Nothing to stop: it sends nothing about you |

## Maintenance & contributing

Solo-maintained as an open-source side project. Issues and pull requests welcome on a best-effort basis. See [CONTRIBUTING.md](CONTRIBUTING.md) for what's in scope and what's not.

## Security and conduct

Report a vulnerability privately as [SECURITY.md](SECURITY.md) describes. Participation follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

The repo is MIT — see [LICENSE](LICENSE). The files setup writes into your project are [MIT-0](LICENSE-MIT-0), so you owe no credit for them.

Bindwright works with Claude Code. It is not made by, endorsed by or affiliated with Anthropic.
