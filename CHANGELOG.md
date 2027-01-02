# Changelog

All notable changes to this project will be documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the project follows [SemVer](https://semver.org/) from v1.0.0 onward.

Earlier conversational `v17` and `v18` mentions never shipped as standalone artifacts — they're consolidated into the v1.0.0 release.

## [Unreleased]

New entries go in `changelog.d/`, one file per pull request; the release folds them in here.

## [v9.0.0] — 2027-01-02

Closing a session now cleans up the branches that closed pull requests left on GitHub, a line above the prompt shows how long your session has become, and a self-hosted review runner needs its programs on its own PATH.

### Breaking

- **A self-hosted runner needs the review's programs on its own PATH.** The review workflows now empty `BASH_ENV` for their steps, since a file it names could put a version manager back in front at every step and let a pull request's own files pick the Python. A runner that finds `python3`, `gh`, `jq` or another program only through such a file therefore stops reviewing after the update. Before you update, put the programs that `.github/review-gate.yml` lists on the PATH the runner starts with, for example with a `PATH=` line in the `.env` file in the runner's folder, and restart the runner. GitHub's own machines need nothing. Own docs to check: `install each on a self-hosted one`.

### Added

- **Closing a session finds the branches that pull requests closed unmerged left on GitHub** (`skill-check` 1.4.0 checks the step ran). GitHub deletes a branch by itself only when its pull request merges, so the branch of one closed without merging stayed until someone removed it by hand. `/close-session` now runs `.github/scripts/leftover_branches.py`, which prints a delete command for a branch only when your account opened every pull request from it, each was closed unmerged, and nothing was pushed to it since. It names a branch it is not sure about, such as one that looks long-lived, with the reason it stays. The command deletes the branch only while it still sits at the commit that was checked, and the session runs it itself, so your own deny rules still hold. `/bindwright:update` names a rule or workflow of the project's own that does this job and leaves it in place, so you can take it out once the new step has deleted a branch there.
- **A line that shows how long your session has become.** The `session-facts` mod (1.11.0) now keeps the session's compactions, its transcript's size and its age in days above the prompt, with a word on what they add up to, from short, average and long to massive and titanic. A figure turns yellow at 10 compactions or 100 MB and red at 40 compactions or 400 MB, since a long session's transcript grows by about 10 MB per compaction. Until now only the card that suggests a fresh session told you, each time one of its levels was crossed; its levels stay as they were. `/session-facts phone` shows the line too (#2416).

### Changed

- **Every project on GitHub is told to delete the work branch of a pull request it closes unmerged.** The step lived only in `review-tiers.md`, which a project without AI reviews never gets. It is now in `git.md` too, which also says never to delete a long-lived branch that way. `review-tiers.md` and the `ci-watch` message at the 10th red round now say so as well. Own docs to check: `lives in this repo rather than a fork`.

### Fixed

- **A pull request has fewer ways to pick the review's Python on a self-hosted runner.** A temp folder mounted `noexec` made bash skip the script that starts the chosen Python, so the pull request's own files could choose again. The step now tries that script first, and stops with a message that names the folder when a version manager sits in between. Two rare setups stay open: such a folder together with an empty entry at the front of PATH, and a `python3` wrapper that starts Python under its own name (#2446).
- **Fewer deep reviews that fail before they start leave an earlier pass standing.** When the run failed before it named the pull request's commit, as on a runner without Python, the `Review gate` kept the last result and the pull request could merge. The last job now finds the commit itself and fails the gate, with a commit status alone when Python does not run there. The earlier pass still stands when the asker's access cannot be looked up or GitHub does not answer the last job, and it counts again when only that status was written and a routine review of the commit finishes later. A later request that had already finished has to be asked for again.
- **The gate no longer blames a missing `python3` when Python runs but could not be set up.** With a full disk, say, it now names the failed setup and points to the step's log.
- **The changelog page's group headings are easier to spot.** "Added", "Changed", "Fixed" and the rest are now larger than the entries under them. They are no longer set in small grey capitals, a style the other pages had already dropped.
- **A pull request that needs no research opens with `--assignee @me` too** (`ci-watch` 1.16.11). The `@` made the mod unable to read the command, so a cascade, a docs-only PR or a step of a Bindwright update was asked for five web lookups until the flag was dropped.
- **A branch delete that names the commit it expects is not held while a pull request waits for research** (`ci-watch` 1.16.12). The mod could not read `git push --force-with-lease=<branch>:<commit> origin --delete <branch>`, so it counted it as new work on the pull request.
- **A screen reader can tell the old way from the new one on the landing page.** Each crossed-out line under "What changes" now starts with "Before:", or "Antes:" in Spanish, which only a screen reader says, since most of them skip the line drawn through the text. The page looks the same.
- **The prompt cache's countdown survives a reload after a `/clear`** (`session-facts` 1.11.1). The mod kept saving the last reply's time under the session that had ended, so a reload in the new session lost the countdown, and the old session's file held another session's time. The compaction of a big conversation left idle now also runs only while the session that got the last reply is the open one.
- **Settling a clash in an update no longer leaves a comment half old and half new.** When an update clashed with part of a comment or paragraph the project had changed, only the clashing lines were settled, and the project's other lines around them could contradict the new text. `/bindwright:update` now reads the whole comment, paragraph or function around a clash and settles what no longer fits along with it.
- **An update on Windows no longer stops on a `helper.json` with no real change.** Copying the file over one that already said the same changed only its line endings, which git could show as a change and then refuse to switch branches. The update now copies it only when the content differs.
- **The release rule no longer names a review check in projects that have none.** It said that any workflow change made on a feature branch fails the review check, which is not so, and projects without the AI review read it too. Now only a project whose AI review runs in CI reads what a changed review workflow does to its review, and a project that runs no GitHub Actions no longer gets the part about workflow files at all, in the release rule or the Git rule. Own docs to check: `fails the review check`, `will fail that check`.

## [v8.35.1] — 2027-01-01

On a self-hosted runner, a pull request can no longer pick the Python its review runs, and an update says where each workflow file lands and raises fewer clashes over text a file already has.

### Fixed

- **A pull request can no longer pick the Python that a review runs on your own runner.** When `python3` there belongs to a version manager such as pyenv, asdf or mise, files in the current folder decide which program it starts, and in a review that folder can hold the pull request's files. Every job of both review workflows that uses the runner's own `python3` now finds it outside that folder first and keeps to it, with its virtual environment when it has one, and stops with a message when `python3` does not run there. The two jobs that write and post the routine review do not use it, so nothing changes in them: they need Python 3.11, and take `/usr/bin/python3` when it is new enough or set one up. On GitHub's own machines nothing changes either (#2401).
- **The comment on the first job of the routine review is true on your own runner.** It said that the `Review gate` check appears on a new commit at once. With `REVIEW_GATE_RUNNER` set, the check appears only when a runner picks the job up, so a busy or stopped runner delays it. Own docs to check: `check on its head commit at once` (#2409).
- **Fewer clashes over text your workflow files already have.** A file that ships in a later PR, such as a review workflow, can land with a line of your own in it. The next update then compared it with a base one or more releases too old, so it reported clashes over lines that were already there. It now takes the text that landed as the base once merging that text into your copy changes nothing. A copy that holds only part of it keeps the older base, so the rest is still offered. One case stays as it was: when an update holds a file with lines of your own back for a later PR once more, the file returns to the older base. So that PR can still raise those clashes, and it can miss a change the release took back (#2405).
- **A gitflow project can take a workflow update before its first release.** Workflow changes go to `main` first, but before a first release `main` may not hold the code their checks work on, so the PR could not pass there and every update offered the same file again. The rules and the update now send such a change to `develop` with the rest of the work, all but the AI review workflows and any GitHub starts only from the default branch, such as the weekly `pin-check.yml`. Those go to `main` even then: the first time in a PR that also brings the helper pin, later in PRs of their own, and the update's last step says how to build each (#2407). Own docs to check: ``starts on a `hotfix/<name>` branch from``, ``a change to `.github/workflows/` lands on``.
- **The update's last step says where every workflow file goes.** `size-check.yml` and other changed workflows now have a place in the order of its PRs, the commit type comes from your project's own `git.md`, and when a release changes the review workflow together with a comment in `.github/review-gate.yml` about both reviews, a project that owns or edited that file is told to merge the workflow first. The search for unfilled placeholders no longer stops at GitHub's own `${{ ... }}` (#2406).
- **The note on `REVIEW_GATE_RUNNER` is true in every project.** The comment in `.github/review-gate.yml` said the variable moves the size check, which holds only for the one Bindwright ships, and it did not say how to move every review job to GitHub's machines when `runner` names a machine that is down. It now covers both, and says that your other CI workflows never follow the variable (#2408). Own docs to check: `moves that job, every other review job and the size check to a runner`.

## [v8.35.0] — 2027-01-01

On Linux with systemd, runners on your own computer can share one program and a memory limit, on Linux and macOS they can clean up after each job, and a private repo whose GitHub Actions budget is spent can move its reviews to its own runner.

### Added

- **Local runners on Linux and macOS clean up after each job.** `/bindwright:local-runners` now offers a script that runs after every job. It deletes the actions the job downloaded, which the next job fetches again anyway, and that runner's logs and Claude Code sessions older than a day. While the runner's folder is over a limit you pick (3,000 MB when you pick none), it also deletes the oldest tool versions, which the jobs that need them download again. Outside the runner's folder it deletes only the sessions Claude Code kept of jobs that ran in it, and leaves the notes in their `memory` folders. On Windows the offer stays a step in a workflow that deletes old logs.
- **The runners row names each runner.** For a set with a `repo`, the `runners` mod (1.5.0) shows the runners GitHub lists for it with their states, in order, such as `my-game on · linux-1 busy · linux-2 idle · win offline`, instead of a count of how many are online. When GitHub gives no answer, the row shows no names until the next check that gets one. With one set per project, each project gets a row of its own with its own Start and Stop.
- **`/bindwright:local-runners` measures what your jobs really use.** It offers to watch the repo's Linux runners while the heaviest workflow runs, also inside WSL, and keeps the most memory one of them held and the disk its folder and the jobs took. Jobs that use containers cannot be measured. The next time it works out how many runners fit, it goes by that instead of a fixed guess.
- **Local runners can start and stop by themselves.** Add `"onDemand": true` to a set in `~/.claude/mods-data/runners/runners.json` that has a `repo`, a `start` and a `stop`, and the `runners` mod (1.6.0) starts it when one of its repos has a queued or running workflow run and a runner of it is offline. It stops the set after 10 minutes with no such run and no job, so idle runners hold no memory. Stop on the row keeps the set off until you press Start, and a script can do the same with a file beside the list, such as `my-game.hold`: the set does not start by itself while the file exists. A set with a repo that lists no runners, as with an organization's, starts by itself but is not stopped. It works only while a Claude Code session is open, and any run counts, also one on GitHub's own machines. `/bindwright:local-runners` offers it.
- **Local runners on Linux can share one program and a memory limit.** `/bindwright:local-runners` now offers a script, for Linux and WSL with systemd, that keeps one read-only copy of GitHub's runner program for every runner on the computer, over 400 MB less for each further runner. It checks each download against GitHub's SHA-256 and looks for a new version once a day. The same step gives a repo's runners one memory limit together, normally 8 GB at most, so a job that runs away cannot take the computer's memory; containers that a job starts are not counted. Runners whose jobs run in a `container:` keep a program each. `runner-share.sh detach` gives a runner its own program back; one that is to stay is then registered again, so that it updates itself.
- **Reviews can run on your own runner when a private repo's GitHub Actions budget is spent.** The first job of both review workflows always ran on GitHub's machines, so without budget `Review gate` never reported and no PR could merge, even with a runner of your own free. Give that runner a label no other runner has, such as `review`, and set the repository variable `REVIEW_GATE_RUNNER` to its labels as a JSON list (`gh variable set REVIEW_GATE_RUNNER --body '["self-hosted", "review"]'`): every review job and the size check then run there. Without it nothing changes. A deep review also passes its result between jobs as a GitHub artifact, so it still needs artifact storage to spare. Use the variable on private repos only; the `runner` note in `.github/review-gate.yml` says what the runner needs. Own docs to check: `runs-on: ubuntu-latest`, `Init review gate`, `runner_labels`.

### Changed

- **A review on your own runner uses the system's Python when it is 3.11 or newer.** The routine review then takes `/usr/bin/python3` and leaves no copy of Python on the runner. With any other Python, such as an older one or a version manager's, it still sets one up, as it did on every self-hosted runner before: a copy of about 300 MB.
- **`/bindwright:local-runners` counts one repo's runners against 8 GB of RAM together,** which leaves some for a second repo's runners on a computer with enough of it. One runner is always allowed when the computer has room, also when its job needs more. Until your jobs are measured, a runner is budgeted 14 GB of disk instead of 20, which is what GitHub's own machines give a job. On a computer with a lot of memory it can now recommend fewer runners than before, and it says when that share is the reason. Runners you already have stay as they are.
- **The screen checklist loads for a Flutter app's texts and its Android launch screen.** `screens.md` now also loads when a session reads an `.arb` file, which holds the app's texts, or `launch_background.xml` in an Android `res/drawable*` folder, which Flutter's launch screen is drawn from. The other files there, such as icons, do not load it, and neither do the theme files where Android 12 and later set their own splash screen.

### Fixed

- **A very long review in a language such as Japanese or Russian no longer leaves the gate red without a reason.** The routine review was checked by its characters only, so a long one in letters that take two or more bytes could pass the check and then be too large for the step that posts it. The reviewer is now told a limit in bytes too, and its review is checked against it: one that is too large fails with a line in the log that says so, and the next attempt gets its turn. A failure while the review is packed for that step now fails the review job, where it used to hand over an empty review.
- **On a runner with Bash 3.2, the version macOS ships, a review step ends again when it cannot switch off the runner's own git hooks.** Since 8.34.0 such a failure did not end the step there, so it went on with a hook still on. The review itself goes on: the next attempt takes over or, when the step was the one that lists the template files, the deep review runs without that list. Bash 4 and later, which GitHub's Ubuntu runners have, always ended the step.
- **An open cascade PR can take `main` in again without new lookups.** The `ci-watch` mod let a cascade PR open without the five lookups, but held a later push to it that merged `main` in again, as after a hotfix. From 1.16.10 such a push from the session's own folder goes on too, when every commit it leaves on the PR is on a protected branch whose rules require a pull request, or is a merge that git makes the same way by itself. That check needs git 2.45 or newer and takes up to 10 such merges. The same push from another folder still waits for the lookups, and so does one that adds work of its own or an edit inside a merge.
- **The private words guard sees one more way a write can leave a private repo.** Windows PowerShell 5.1 joins every word after it, the repo option included, to a word with a space that ends in a backslash. So for a `gh pr`, `gh issue` or `gh release` write in PowerShell, the guard now counts the repo as not clear when a backslash in the command's text may end a word: one of an odd number in a row, before anything but a letter, a digit or one of `_ . * -`. That holds even where nothing would be joined. It refuses such a write, as any other whose repo is not clear, when it finds a listed word in the command or a file it names, or when a body or notes file it is given (`--body-file`, `--notes-file`) cannot be read before the command runs. A backslash that only a command's output or a character code brings is not seen, and `gh api` and `git` are read as before. The refusal says how to write the command instead.
- **A held review workflow's PR gets through its two local reviews more easily.** In the last update round such a PR was blocked over a commit with only a title, and one reviewer read the whole PR description, which it is not meant to see. `/bindwright:update` now says what that commit lists and what to do when a review blocks the PR over its message, and `review-workflow.md` says to keep the reviewers off the description.
- **Local reviewers no longer have to delete their scratch folder.** The project's own deny rules could refuse that delete, so the reviewer spent turns on it. The folder now stays until Claude Code clears the session's scratchpad. This covers `review-workflow.md` and `local-review.md`. Own docs to check: `deletes that folder before it returns its verdict`.
- **Reading an update's changes no longer prints whole files.** The command `/bindwright:update` suggests at the end leaves out the update's own record, which holds the full text of each file on one line.
- **The guards read more PowerShell paths that start with a variable.** A release command with a file such as `$env:TEMP\app.zip` outside quotes is no longer refused as syntax the parser cannot read. That holds when the whole command is plain: names, flags, paths, single variables and text in quotes, with `;`, `|`, `&`, `2>&1` and line ends between them. A command with anything else in it can still be refused as before, such as one with a bracket, a comma, a backtick, a comment, a sign like `~` or `@`, a flag with a colon or a variable in it, a lone `.`, `-join`, a name joined to a quote, or text in double quotes that holds a doubled quote, or a variable beside signs such as `#`, `?` or `(`. In most of those, double quotes around the path are enough.
- **The example Stop commands no longer stop another project's runners.** The example in the `runners` mod ran `wsl --shutdown` and ended every `Runner.Listener` process, which stops the runners of every project on the computer, in the middle of their jobs. It now stops each runner through the `svc.sh` in that runner's own folder, and `/bindwright:local-runners` says to keep each command to the repo's own runners. If your `stop` in `~/.claude/mods-data/runners/runners.json` holds one of those two commands, change it as the example in the mod's `hooks/rules.ts` shows:
  - Each Linux runner installed as a service: one `svc.sh stop`. Then `start` must run `svc.sh start` for each of them too, since a script that only boots WSL starts nothing while WSL is still up.
  - A Windows runner installed as a service: `Stop-Service` with the name in the `.service` file of its folder, from a session with administrator rights. Without them the command is refused and the row does not say so.
  - A Windows runner started by a script: end only the `Runner.Listener` process that runs from its folder.
- **The runners row checks GitHub before it shows a set as on.** Two projects' runners have the same process names, so a stopped project showed as on while another one's ran. When GitHub lists runners for every repo of a set, the set is now on only when its processes run on this computer and one of those runners is online. The processes still decide alone for a set without a `repo`, when GitHub lists no runner for any of its repos, as with an organization's, and for two minutes after a Start that worked. They also do when one of its repos lists no runners or cannot be read, unless the last Start failed: then the set stays off until one of its runners is online. GitHub does not say which computer a runner is on, so a set also shows as on while another project's processes run here and one of its own runners is online on another computer.
- **A WSL disk that several sets share shows once.** The last of them carries it, as `shared disk`, and it is read while the listed processes of any of them run. For a set that lists only `vmmemWSL`, that is while WSL is up, also with the runners stopped.
- **The runners row no longer counts runs that GitHub left queued for good.** The `runners` mod (1.6.0) leaves out a run that has been queued for 48 hours or more, and counts the newest 100.
- **The usage-guard mod's list of stop commands says to stop only the project's own runners** (`usage-guard` 1.4.3). A command such as `wsl --shutdown` in `STOP_COMMANDS` ends the runners of every project on the computer, in the middle of their jobs. The list now says so. It also says how to keep runners off that the `runners` mod starts on demand, and that they then stay off after the limit resets, until you press Start on the runners row or remove the file that holds them. If your list holds such a command, change it to stop each of the project's runners by its own service, or by its own folder when it has none.
- **A new list item next to one you reworded no longer comes back as a clash.** `/bindwright:update` merges Markdown files line by line, so an item a release added right beside one the project had reworded was reported as a clash, though nothing needed a choice. In a bulleted list whose bullets are not indented, with no blank lines between its items, both are now kept: the project's wording, and the new item in its place. The same goes for an item the project added beside one a release reworded. A clash where both sides changed the same item still comes back. So does one in a numbered list, one with a blank line in it, one with an item longer than a line, and one where the other side's file already holds the very item that was added or reworded to.
- **A usage pause ends when you switch to an account with no 5-hour window.** After a `/login` to another account, the `usage-guard` mod ended a pause only when the new account reported the same window the pause was for. A verified Ultra account has no 5-hour limit, so a pause on the 5-hour window of a Pro or Max account stayed on, and every session waited for the old reset. From 1.4.2 a window the new account does not report counts as clear, once a session has read the new account's limits and none of them is near its line. Each session now notes which account its figures belong to, so old figures it noted before a switch no longer count as the new account's. Old figures it first notes only after the switch still do.

## [v8.34.1] — 2026-12-31

The private words guard refuses fewer private releases in PowerShell over a backslash in a file path.

### Fixed

- **The private words guard refuses fewer private releases in PowerShell.** It refused a `gh release` with a listed word in it, even with a private repo in `--repo`, when a file path had a backslash together with a `*` or a variable, as in `.\dist\*.zip` or `"$env:TEMP\app.zip"`. It now reads that backslash as part of the path. Some paths with a variable are still refused, such as `$env:TEMP\app.zip` without quotes, `"${env:TEMP}\app.zip"`, or one that ends in a backslash. Write the file's path without a variable there.

## [v8.34.0] — 2026-12-31

An optional guard checks your commit messages, issues, pull requests and releases on public repos for your private names and can list the issues, pull requests and releases that already hold one, the doctor looks for secret files on the site you publish, and updates stop at fewer snags.

### Added

- **The doctor asks your live site for files that must never be public.** `/bindwright:doctor` can now ask the site itself for `.env` files, `.git` files and the usual backup names, 15 fixed paths in all, and names each one that comes back looking like the real file. It first asks you whether the site is yours to check, and it looks for a proof that the site publishes your project: the doctor offers to write a small `bindwright-proof.txt` for you to publish, and until the site serves that same text it sends no other request. It never shows or saves what an exposed file holds. It needs Node 18 or later. It reads the first 16 KB of each answer, and names a file as not checked when the answer does not settle it, such as a redirect, a limit on requests, a server error or a compressed reply. A secret under any other name or path is not found.
- **An optional guard checks what you write on public repos for your private names.** The new `private-words` extra reads a list of words you keep in `~/.bindwright/private-words.txt`, and refuses a commit message, tag, pull request, issue, comment or release that holds one of them when the repo is public. It covers the shell, a GitHub MCP server and what Claude in Chrome types on a github.com page. The list stays on your computer, and without one the guard does nothing. When a listed word turns up, it asks GitHub without signing in whether the repo is public. When a write's text is only known once the command runs, such as a body held in a variable, it checks the whole command and the files it names, and when that text is in a file it cannot read, such as one that is not there yet or is not UTF-8, it refuses the write unless the repo is private. A command its parser cannot read, such as one with a bash array, is refused in any repo when it names a write. It needs Python 3.8 or later and Node 18 or later. It does not read a command whose program is held in a variable (`"$GH" pr create`) or started by an unusual runner, the files a commit or a release adds, a branch name `git push` sends, text another program builds or prints while the command runs, a file given on standard input, a web request sent with `curl`, `wget` or PowerShell's web commands, a variable set by an earlier command, a commit made before its folder has a GitHub remote, a command given to another shell as text (`bash -c "..."`), `gh` commands other than `pr`, `issue`, `release` and `api`, or text published before. `/bindwright:setup global` turns it on.
- **See where a private name already shows on a GitHub repo.** Once the private words guard is on, `/bindwright:setup global` offers to look back: it goes through every issue, pull request, comment, review and release of a repo you name, old versions of edited texts included, and lists each place that holds a word from your list, with a link. Whatever it could not read, such as reviews past the first 100 on a pull request, is named as not checked. It reads with your own `gh` login, compares on your computer so the words are never sent, and changes nothing. It does not read commits, tags, files, old titles, discussions, gists or wikis.
- **The doctor looks for secret files in the folder your site is published from.** `/bindwright:doctor` now names these in the folders that go live, before a deploy puts them where bots look for them: `.env` files, `.git` folders, database files and dumps (`.sqlite`, `.dump`, a compressed `.sql`), and copies ending in `.bak`, `.old`, `.orig`, `.save`, `.swp` or `~`. A plain `.sql` file or an archive counts only when its name holds backup, db or database as a word of its own, or a word that ends in dump: `db-2026.zip` and `mysqldump.sql` count, `mydb.zip` does not. It needs Node 18 or later, and says so when there is none. It goes by these names alone, so a secret in any other file is not found. It opens none of the files and sends nothing about them; for GitHub Pages it asks GitHub, with your own login, which branch and folder the site is built from. For a site published from the root of the repo on another host, it tells you how to check that the server does not hand out your `.git`.

### Changed

- **The review workflows say more about self-hosted runners.** The comment at the top of both workflows now tells a runner's owner to keep a `GIT_CONFIG` variable out of the runner's environment, since the checkout then fails and no review runs, and that the review jobs are written for Linux runners. The steps that switch off the runner's own git hooks also read and write each hook's name in the same byte form. No hook name tried so far was missed before. Own docs to check: `On Windows a hook whose name is not valid UTF-8`.
- **The skills name only the marketplace Bindwright is installed from.** Bindwright is no longer waiting for a listing in Anthropic's plugin directory, so setup, update and remove stop mentioning an install from there. Installs and updates from the wrights marketplace work as before.
- **The tool-rules guard refuses fewer inline scripts.** It used to refuse any `python -c`, `node -e` or script fed to an interpreter as a here-document or here-string that held a backslash. Now it refuses only two backslashes in a row that Bash would pass on as one: inside double quotes, or in a here-document whose word has no quotes. A lone backslash runs, and so does any inline script in PowerShell. On Windows, a Claude Code older than 2.1.340 drops one of every two backslashes in any quotes, so there the guard refuses two in a row in single quotes and quoted here-documents too. Own docs to check: `inline script holding a backslash`, `inline script holding backslashes`.
- **The careless screen signs cover the last part of the checklist they come from.** `screens.md` gets nine more lines. They ask for one thing the eye lands on first, colours, a font and icons picked for the product, and a control next to what it changes. On the web, a list's filters, search and sorting live in the address, except anything private, so a reload or a shared link keeps them. Text gets the width it needs, related things sit close together, an empty list says what goes there, and in a row or list of brands a well-known one shows as its logo. Four older lines say more: no greeting takes the top of a screen, one thing has one name on every screen, hovering or selecting something never pushes its neighbours, and no dots, bars or slashes join separate facts on one line. Your project's own rules still win over any line. Own docs to check: `Help people need stays in view`, `no internal or technical terms`, `Nothing jumps while the page loads`, `no arrows, stars or other symbols`.
- **The site is calmer and more even, in both languages.** The switches mark your choice in grey instead of green, so the install button stands out. On a wide screen each list on the settings page has one "Default" column heading instead of a badge on every row. Nothing fades in or counts up as you scroll, the footer line starts and ends with the text, the header links are evenly spaced, and every project's bar is drawn to the same scale.
- **The careless screen signs load where your screens really are.** `screens.md` loads only for file types that usually hold a screen, so a game's script files, a script that writes a site's pages or the Markdown posts a site publishes never loaded it. `/bindwright:setup` now compares that list with your project's files and adds the folders it misses, or the file itself when it sits at the repo root. `/bindwright:update` makes the same check and adds them on your yes. A list that already covers every screen stays as it is, and neither command adds a list to a `screens.md` that has none, since it already loads in every session.

### Fixed

- **The review workflows encode and decode their `base64` text, and take their nanosecond time stamps, in forms a Mac accepts too.** Older macOS versions refuse `base64 -w0` and `base64` with a file name as an argument, and print a letter `N` for the nanoseconds of `date +%s%N`, so a review on a self-hosted Mac could stop at those steps, the deep one already in its first job. Those calls now work on Linux and on macOS 13 and later. Other steps still expect Linux. Three read GitHub's time with `date -u -d` and may fall back to the runner's own clock on a Mac, and the ones that end processes a review left running look for them under `/proc`, which a Mac does not have. No review has been run on a Mac. The runner note in `.github/review-gate.yml` also names `base64` and `timeout` among the programs the jobs call. Own docs to check: `curl, tar and sha256sum`.
- **The plugin's own privacy text names what the doctor reads from GitHub.** It mentioned your `gh` login only for setup and the review counts, while `/bindwright:doctor` uses it too, to check things such as whether the board is public. The full list stays in the main README.
- **The tool-rules guard no longer notes commands that only read `/tmp` or `C:/tmp`.** Its row on scratch files in a fixed folder noted any command that names the folder outside quotes, one that lists, reads, searches or deletes there included, so its log could not show whether the row is right. Now it notes only a redirect into the folder, such as `> /tmp/x`, and leaves out names of the shape `mktemp` makes. Any other write there, such as `cp`, `mkdir`, `touch` or `curl -o`, is no longer noted either. The row still only notes and refuses nothing.
- **The tool-rules guard finds an inline `node` script in two more commands.** It let through a script whose backslashes Bash changes right after a quoted `node` with an option, with no space after the `;`, `&` or `|`, as in `echo 'run node -x';node -e "..."`, and after an option joined to a quoted value with a space in it, as in `node --title="my app" -e "..."`. It also refused `node -v;echo -e "..."` and `echo $(node -v) -e "..."`, where the text belongs to `echo`. A script after an option that holds a substitution or a redirection, or a `;`, `&` or `|` outside quotes, as in `node --title=$(hostname) -e "..."`, is no longer refused, since the guard now reads only options it fully understands. A value written as its own word, as in `node --title "my app" -e "..."`, is still not seen.
- **An update that ships a file in a later PR names the right branch to start from.** When that PR's branch is behind, `/bindwright:update` used to offer a new one cut from `develop` under gitflow, even for a workflow file that ships from `main`. It now names the branch the file ships from.
- **ci-watch lets a corrected pin through when it is pushed from another folder (ci-watch 1.16.9).** Correcting the release a plugin marketplace's open PR points at, with a push such as `git -C <marketplace folder> push origin <branch>`, was held until five web lookups were made, though the PR itself opens without any. The mod now reads that branch in its own folder, so a push from there that only lands what a Bindwright update wrote passes too. A push that adds any other change, names no branch or deletes one still waits.
- **The CI watching doc asks for a wait the tool allows.** Without the `ci-watch` mod, `docs/ci-watching.md` asked for a one-hour monitor, which Claude Code cuts to 30 minutes, so a long check looked stuck. It now names 30 minutes, says to start the monitor again while checks are pending, and calls a check stuck after an hour. Own docs to check: `timeout one hour`, `timeout_ms`, `3600000`.
- **An update follows a section you moved.** When you had moved a section of a Markdown file elsewhere in the same file, and a release changed that section, `/bindwright:update` reported a clash at its old place. The new text now goes where you moved the section when you moved all of it, its heading and subsections included, changed nothing in it and wrote nothing at its old place. The clash still comes back when the section's heading stands in the file more than once, when you marked the section to keep, and when the file's keep markers do not pair up. It can also come back in less clear cases, such as a release that changed the section's headings or the text right beside it, or an extra blank line you left at the old place.
- **The plugin's privacy section names what the code-style command reads on GitHub.** With your yes, `/bindwright:code-style` lists your repos through your own `gh` login and clones the ones it reads into a temporary folder. The section named setup, the doctor and the review counts, but not this command.
- **The warning about huge scratch folders says when it measured them.** At the start of a session it could show an old size as if it were current, even after the folders had been cleaned up. It now reads, for example, "held 60.2 GB on 2026-12-28 at 14:05". A size saved by an older version has no time, so it gives no line until a session start has measured them again.
- **An update no longer stops for a branch it is about to leave.** When you start `/bindwright:update` on a branch with an older bind record, it goes on when it can move to a branch of its own, and stops only when the branch it ends up on is still behind.
- **An update asks you to create a missing `develop` before it needs one.** Under gitflow, when the remote has no `develop` yet and `main` is the default branch, `/bindwright:update` hands you the line that creates it at the start, so its pull request has a branch to open into. With another default branch it says why it cannot and stops.
- **A pull request that ships a held-back file is sent to the right branch when yours predates the setup.** `/bindwright:update` now names the branch the file ships from there too.
- **`/bindwright:update` keeps every step in reach.** Its instructions were one file of 72 KB. When a long update filled the session and Claude Code summarized it, only the first part of that file came back, so the later steps were gone. A session that read the file by hand could also get it cut in the middle. The long steps now sit in a file each, which Claude reads right before the step, and again after a summary. The steps themselves are the same.

## [v8.33.0] — 2026-12-28

The careless-screen checklist grows and now loads with files that usually hold a screen, updates can write only the files you name, and review trials clean up after themselves.

### Added

- **An update can write just the files you name.** When a file of an update ships in a pull request of its own, such as the review workflow, `/bindwright:update` now writes that file alone on its branch. Before, it ran the whole update there and then put every other file back by hand, one by one.

### Changed

- **Bindwright installs from the wrights marketplace only.** The README and the plugin's own page no longer announce a listing in Anthropic's plugin directory, which takes plugins with hooks and local code only from verified publishers. Nothing changes for an existing install.
- **The list of careless screen signs has eight more lines.** The list now also asks for real photos instead of drawings made in code, colours that always signal the same thing, no stock phrases, one format for dates and numbers, one main action, no border where spacing already separates, one width for pages of the same kind, and things that line up exactly. Two older lines say more: sparkles that only say "AI" are not an icon, and a row that opens something shows it under the pointer and on keyboard focus. Any rule of your project still wins where it disagrees. Own docs to check: `An emoji is not an icon`, `each control inside the row keeps its own action`.
- **The careless screen signs have a file of their own, and six more lines.** The list moved from `visual.md` into a new `screens.md`, which loads when a session reads a file that usually holds a screen, so sessions that open none no longer carry it. `visual.md` keeps a pointer that asks a session to read the list before it adds, edits or reviews a screen whenever the list has not loaded by itself. The new lines ask for controls that look and work the same on every screen, numbers only where the order matters, errors that say what went wrong and what to do next, no pop-up message for what the screen already shows, no fade-in on page load or scroll, and corners that match when one box sits close inside another. Three older lines say more: grid and dot patterns count as decoration, numbers compared down a column line up digit under digit, and an arrow icon stands for what the button or link does. `/bindwright:update` adds the new file. If you edited the list in `visual.md`, move your lines to `screens.md`. Own docs to check: `Signs of a careless screen`, `no glow, gradient or blur`, `no arrows, stars or other symbols`.

### Fixed

- **A review trial cleans up after itself.** Each reviewer and judge of `/bindwright:review-trial` now works in a temp folder of its own and deletes it at the end, and the skill removes what one that was cut off left behind. Replaying old commits ran their tests as they were then, so leaks fixed long ago came back, and on one computer they had filled 16.8 GB.
- **Two reviewers on the same change no longer overwrite each other's files.** The rules for the two local reviews, on a pull request that edits the review workflow and in a project without CI reviews, now give each reviewer a scratch folder of its own.
- **A script's headless browser really stops.** The rule on scratch files now says to stop a browser by its profile folder and to let it pick its own debugging port. On Windows the process a script starts can hand over to another one and exit, so stopping it left the browser running.
- **An update merges a renamed skill you already moved.** When a session skill sat under its new name while the update's record still held the old one, the update offered its whole text to merge by hand and called the old file deleted. It now looks the file's last version up under the old name and merges your edits as usual.
- **An update's small first PR follows your commit format.** The PR that moves the pin of Bindwright's helper used a fixed title without a scope, which breaks the commit rule Bindwright itself installs, so a review could block it. It now has a scope, and a project with another format gets its own.
- **An update gets a branch of its own in more projects.** Only projects whose reviews check Bindwright's template text got one, so in the others the update ran on whatever branch was checked out, beside unrelated work. Those now get one too, unless your branch itself changed one of the files Bindwright wrote, or the branch updates land on has no setup yet. Then the update runs on your branch, as before.
- **A shipped file no longer reads as still waiting.** A file that ships in a later pull request keeps its entry in Bindwright's record until the next update. The update now says so, and leaves the file out of what is still to do.

## [v8.32.0] — 2026-12-26

An update can merge its small helper pull request before the rest of it runs and asks about fewer conflicts beside sections you kept, and after a red check ci-watch can count the research you do from the moment the first check fails.

### Changed

- **`/bindwright:update` can land the helper pin before the update runs.** The pin's small pull request used to come after the whole update had run, so the session had to stash the update and your own changes, and bring them back later. Now, when a project's reviews run the template check and the pin on the branch updates land on is older than the plugin, it asks before the update itself runs whether to open and merge that pull request first. Once that pin is in place, the update runs on a branch of its own, so it never has to be stashed. That is the branch you started on when it was cut for the update, which it asks unless the name says so. Otherwise it is `chore/bindwright-<version>`, used again when it exists and cut from the branch updates land on when it does not. Your uncommitted changes come along, though it asks you to commit, stash or unstage them when git cannot carry them over. On a no it asks again once the update has run, and on a yes it stashes the update while the pin lands, as before. When the pull request you said yes to at the start cannot merge yet, the update stops before it runs, and the run you start once it has merged picks the branch the same way.

### Fixed

- **Both review prompts say that the template check lists lines too.** Since 8.31.0 the check also lists the unedited lines of a Markdown file your project edited, but the prompts of the routine and the deep review still spoke of whole files only. A reviewer reading that strictly could have blocked your pull request over a mistake in Bindwright's own lines. The review guide already had it right.
- **An update asks about fewer conflicts beside your kept sections.** When a section between `bindwright:keep` markers sat right above or below lines the release changed, `/bindwright:update` reported a conflict, though neither side had touched the other's text. In the prose of a Markdown file, such as a rule or a skill, it now keeps your section and takes the release's lines. It still asks about any other conflict, such as a section in the middle of the changed lines, a line you changed too, text without markers beside the section, a line of code, any line with a `|` in it as in a table, the settings at the top of a skill or a rule, or any file that is not Markdown. When it cannot tell where a code block starts or ends, as with one inside a list or below a line that starts with an HTML tag, it asks about everything from there on.
- **A plain practice push in Bash starts no watch.** A `git push --dry-run` or `git push -n` sends nothing, but `ci-watch` could start watching a pull request because of one, or take a commit someone else pushed within the hour for this session's own. ci-watch 1.16.8 leaves a plain one on the Bash tool alone. One that runs in PowerShell, or beside a commit, a real push or anything else the mod does not read as plain, still counts as a real push.
- **Lookups you make while the other checks still run count toward the fix.** After a red round, `ci-watch` asks for a step back of five web lookups before the fix, and it counted only those made after its own message, which waits for every check to finish. ci-watch 1.16.8 also counts the ones made since the round's first check failed, by the time GitHub gives for it, and its message says how many that step back still waits for. The push of the fix keeps a count of its own, as before, so a session that spent its lookups on another pull request in between can still be asked for more. Lookups from before that still do not count, and the number stays at five. When GitHub gives no time or cannot be read, only those made after the message count, as before, and a reload of the mod forgets the ones made before it.
- **The release rule says how a late change gets into an open release.** `releases.md` told you to compile the changelog once, and the script refuses a version it already wrote, so a change that arrived after that had no named way in. The rule now says to undo the release commits, merge the change in, size the version again and do the release steps again. A larger version goes on from the same branch under a new name, so a fix made on it is kept.
- **The list of careless screen signs gives way to every rule of your own, and says what happens to older screens.** Only your design rules and a look you asked for won over a line of the list, so a review could block on a clash with a rule you keep in another file. Now any rule of your project wins where it disagrees. On a screen built before a line was in the list, the line covers what your change adds or edits, and an older break you leave as it was becomes separate work instead of something this change has to fix. Own docs to check: `own design rules, and a look the maintainer asked for`.

## [v8.31.0] — 2026-12-26

Fewer reviews block your PR on a mistake in Bindwright's own text, the list of careless screen signs has seven more lines, and a plain practice push in Bash no longer spends the research the real push needs.

### Changed

- **The list of careless screen signs has seven more lines.** The section in `visual.md` now also asks for no coloured strip along one edge of a card, row or menu entry, a badge only on the exception, no text anywhere on a screen that repeats or says nothing, words the screen's users know, one dialog at a time, rows that open from anywhere on them, and a page that does not jump while it loads. The project's own design rules still win over any of them.
- **Fewer reviews block your PR on Bindwright's own text in a Markdown file you edited.** A review sends a mistake in Bindwright's template text upstream instead of blocking your PR on it, but only when the file was untouched, so keeping one section of a rule file made every mistake in the rest of it yours to fix. The template check now also lists lines of an edited Markdown file that still equal the template, and a mistake in the text of those lines alone goes upstream. Whatever it does not list is reviewed as before: your own lines, code files you edited, and at times a whole edited Markdown file, such as one your base branch changed after you branched, until you merge the base in. So is how the template's text fits your project. Reviews use it once an update has put the new check on the PR's base branch. Own docs to check: `How this project's own files fit a listed file`, `A file the check does not list gets the normal review`, `Only the files the workflow's own template check lists count`.

### Fixed

- **A practice push no longer spends the research the real push needs.** After a red review round, the `ci-watch` mod holds the next push until five lookups ran, and it counted a `git push --dry-run` as that push, so the real one right after it was refused until five more were done. A plain `git push --dry-run` or `git push -n` on the Bash tool now passes at once and spends nothing. One that also commits, sends a real push, carries an option the mod does not know, or runs in PowerShell still counts as a real push (mod 1.16.7).
- **The two local reviewers of a review workflow PR see where a tied edit ships.** The rule told the author to name that edit in the PR's body "so the reviewers know where it is", but gave each reviewer only the diff and its own prompt, so a review could block on the edit as missing. They now get those lines of the body, and nothing else from it. Own docs to check: `only the PR's diff and its own prompt`, `only the PR's diff`.
- **A project with its own text size scale no longer breaks the list of careless screen signs.** The line on text sizes asked for steps that are each clearly larger than the one below, which read as a fault in a scale with close sizes. It now asks for the project's own scale, and for clear steps only where there is none yet. Own docs to check: `short scale defined once`, `clearly larger than the one below`.
- **Internal work stays out of the changelog.** `git.md` and the `ROADMAP.md` step of `/close-session` asked for a changelog entry for every finished item. They now ask for one only when the item changes what users get, as `releases.md` already did. Own docs to check: `changelog entry goes in a file of its own`, `its changelog entry is added as a file`, `deleted here and added to`.

## [v8.30.0] — 2026-12-26

Projects with something to look at get a short list of the signs of a careless screen, updates ask for less research and leave less to guess, and the page settles on five text sizes.

### Added

- **The visual rule lists the signs of a careless screen.** Projects with something to look at get eight checks for each screen a change adds or edits, such as no glow that means nothing, no emoji as an icon, no "live" dot without a live source, no invented numbers, buttons that name their action and one short scale of text sizes. The project's own design rules win over the list.

### Changed

- **The page uses five fixed text sizes instead of twelve.** Text that sat a pixel apart now shares one size, and the two scrolling panes of the file preview have a thin scrollbar that fits the dark page.

### Fixed

- **ci-watch 1.16.6 asks for no web lookups on three more update steps.** Landing a Bindwright update no longer waits for research when the release moved one of its files and the new copy holds exactly the text the release wrote, when the `claude-code-review.yml` pull request goes before the rest of the update and takes that file from a text a protected branch's bind record keeps for it to the newest published release's own text, or when a push to the open update only fills cells of the credential inventory that were blank or said "not known yet". Markdown docs edited in place in the first two need none either, but a pull request that adds lines of the project's own to the review workflow, or drops them, still asks for it. Own docs to check: `a file the update held back, or the bind record's move`.
- **The update instructions no longer leave seven points to guess.** `/bindwright:update` now says to open no env file or env example file while it fills the credential inventory, which pull request the filled cells go in, whether a rule file the project owns counts for the merge order, and where a personal settings conflict on a branch cut from `main` comes from. The review workflow's pull request takes, of the edits the project's own rules tie to that workflow, only those to a Markdown doc that needs no review; any other, such as a version bump, a `CLAUDE.md` or a file under `.claude/`, goes in the update's pull request. A pull request that repairs a broken review gate may hold such a Markdown doc too. `releases.md` asks for a changelog entry only from a pull request that changes what users get. An answer about when keys are changed is written only for keys that expire. Own docs to check: `Each PR puts its changelog entry`, `Each pull request adds its entry`, `holds only that file`, `changes nothing else but their tests`.

## [v8.29.0] — 2026-12-25

Updates ask fewer questions, ci-watch stops asking for research where none is due, a review can block a pull request over a required thing it leaves out, and the layout check no longer reports texts whose boxes only cross.

### Changed

- **`/bindwright:update` says in which order an update's pull requests merge.** When a release changes the review workflow, merging its pull request too early makes every other open one fail its review. The update now names the order that avoids it, the one case that takes another order, and when to cut each branch.
- **`/bindwright:update` settles blank cells in `docs/security-posture.md` once.** In a private repo it fills what the code shows, asks one question for the rest, and writes "not known yet" where you leave a cell open, so the next update does not ask again. In a copy your project owns it only names the blanks.
- **`/bindwright:update` looks for a test run your own rules tie to a review prompt.** When a release changes a prompt, it names that run before any pull request opens.

### Fixed

- **`ci-watch` 1.16.5 no longer asks for research when an open Bindwright update moves to a newer release.** A push that only brings what the later release wrote goes through, as opening such a pull request already did. A hand edit to a file the release wrote still waits, and so does undoing one of its changes.
- **`ci-watch` says when an update's branch is only behind its base.** Opening such a pull request now asks you to merge the base in, instead of asking for five lookups that would not have helped. The message for a push names the same fix.
- **`ci-watch` says when it cannot tell which branch a push carries.** A push it cannot read is told which form it reads, instead of being named as new work on a pull request it has nothing to do with.
- **`ci-watch` lets you save notes while a red review round waits for its research.** An edit in a folder outside any git repository, such as a scratch folder, is no longer refused.
- **The layout check no longer reports two texts as overlapping when only their boxes cross,** as on a tightly spaced heading that wraps. Where two inline texts cross, it now recolours the letters of each, compares captures of the painted page, and reports the two only when letters are hidden or land on each other. Overlapping blocks, images and controls are judged by their boxes as before, and so is a text it cannot compare, such as one made only of emoji or one that is cut off, and any text on a page with web components or an endless animation.
- **The local review of a review workflow pull request now parses each workflow file it changes.** `review-workflow.md` names two commands that install nothing globally, one for Node and one for uv, since many computers have no YAML parser at hand and a syntax error could pass the one review that pull request gets. When neither can run, the pull request says so.
- **`compact-handoff` 1.1.1 finds what a tool answered when a script ran it.** Its `recall` tool read only the usual place for a tool's answer, which Claude Code leaves empty for a tool run from inside a script, so those answers could not be found after a compaction.
- **A second update on Windows no longer marks `.bindwright/pristine.json` as changed.** The update rewrote the file with other line endings even when nothing in it had changed, so git listed it with an empty diff and could refuse to switch branches.
- **An update no longer asks about a mod that is already current.** A mod at the shipped version whose files all match was offered as an update again in every project, only because old files the package no longer ships sat beside them. When a mod's shipped files did change under the same version number, the question says so instead of naming that version twice.
- **`/bindwright:update` says what to do when a review of a workflow pull request into `main` blocks on Bindwright's own text.** `main` still names the older release there, so the review cannot tell which text is Bindwright's.
- **A review can now block a pull request over a required thing it leaves out,** such as the changelog entry or the `Live check:` line your rules ask for. The review prompts and rules counted a breach only "in the lines it adds or changes", so a missing one could pass. On 30 saved cases, each reviewed once per text, the new one named the missing thing in 6 of 8 cases against 5, and blocked 8 of 22 clean commits against 11, so a missing thing can still slip through. Own docs to check: `in the lines it adds or changes`.

## [v8.28.2] — 2026-12-24

The review instructions now say outright that a synonym still blocks when it breaks one of your project's rules.

### Fixed

- **The review instructions now say that a synonym can still break your project's rules.** They said a synonym "never is" a finding, which a strict reviewer could read as passing a second name for something your rules want named one way. A synonym is still no finding by itself, and a breach of your project's rules still always is one. Own docs to check: `wording that means the same, never is`.

## [v8.28.1] — 2026-12-24

The review instructions can no longer be read as letting a problem through when the reviewer cannot tell whether it was already there.

### Fixed

- **The review instructions no longer read as letting an unsettled problem through.** The line on problems the base branch already has could be read as "when you cannot tell, note it as a follow-up and pass the pull request". It now says that such a problem counts as a finding and never goes under Follow-ups, in both CI reviews and in the local review.

## [v8.28.0] — 2026-12-24

The pull request reviews now share one rule for what blocks a merge and let fewer serious defects through, setup also finds the credentials your .env.example files name, and updates ask less.

### Changed

- **The reviews now say what a finding is the same way everywhere.** The review prompts blocked on "any real finding" while the rules file let only a regression or a break of the PR's own goal block. Now a finding is a problem the PR causes, a breach of your project's rules in the lines it adds or changes included. A problem your base branch already had is named under `### Follow-ups` and leaves the verdict alone, and wrong text blocks only when it can mislead its reader. On 128 saved commits the new text let none of the 40 serious defects through, where the old one let 3 through. Expect somewhat more routine reviews that block a clean PR over something true but harmless: 10 of 33 clean commits against 4 of 33. A gap the comparable community tool shares now counts as accepted only when `.github/review-guide.md` names it. Own docs to check: `any real finding`, `fully clean`, `regression from the base branch`, `comparable community tool`.
- **`docs/security-posture.md` reads right once it is filled in.** Its opening no longer tells you to fill in tables you already filled in, and setup asks about the two rows a repo can't answer: developer machines and third-party apps.

### Fixed

- **Setup and `/bindwright:doctor` find the credentials your app takes, not only your workflows' secrets.** They now also read the names in the env example files git tracks, such as `.env.example`, so a bot token or a database password gets its row in the credential inventory. They read names only, never values, and never open a `.env` file.
- **The reason for the routine review model uses the same numbers as the release notes,** and says plainly that the model before it is the one that costs about three times as much.
- **`/bindwright:update` asks less and says more:**
  - It gives reasons only for the review models it asks about.
  - It looks for a rule of your own on when review models may change, and asks whether Bindwright's trial counts for it.
  - It points out a comment in your review settings that the new models make false.
  - It keeps your own table of review models and changes only the names you agreed to, without a second question.
  - A file you own that already holds the new text settles by itself.
  - It says early that the helper's pin needs a pull request of its own.
  - It names entries in `.bindwright/owned` that no longer protect a file.
  - It reads a session skill again before running it, when the update changed that skill.

## [v8.27.0] — 2026-12-23

Setup and updates now ask which models review your pull requests, the new 5.6 picks catch far more real defects for less money, and a new command finds docs that no longer match your code.

### Added

- **`/bindwright:docs-check` finds docs that no longer match the code.** It picks about 20 claims out of your docs and rules, reads the code behind each one, and lists the ones that are wrong or leave something out, with the line of code that shows it. It fixes them only on a yes.
- **`/bindwright:doctor` checks your workflows' secrets.** It names each secret the workflows use that your credential inventory lacks. It reads names only, never values.
- **Setup tells you which models review your pull requests, and asks if that's OK.** `/bindwright:setup` names the model and effort of the review on every change, of the deeper one for risky changes and of the backup, says in a line why each was picked, and links the full comparison. Keep them, or choose others for any of the three. Your choice is saved with the project's other answers (`advanced.reviewModels`), so an update keeps it.
- **The review trial can give each candidate the review prompt CI uses.** The trial script takes a prompt per candidate, so a trial can replay the prompt your reviews really run with, or compare it with a draft on the same model. Without one, candidates get the trial's own short prompt as before. The skill also warns when Claude Code would give the reviewers an advisor, a second model that can help a candidate and hide what it finds on its own.

### Changed

- **`docs/security-posture.md` keeps only what gets used:** the list of accounts and tokens, and the list of downloads. Setup now fills in the names of the secrets your workflows use. In a public repo, or one it cannot tell is private, it gives you the rows to keep somewhere private instead.
- **`clean-code.md` and `testing.md` hold the parts of two guides worth keeping:** how to prove that a comment-only change left the code alone, and how to trim a test suite, slowest tests first.
- **An update asks before it changes your review models.** When a review runs on something else than our pick or your saved choice, `/bindwright:update` says from which model to which and why, and lets you move, keep what you have, or pick. That covers a pick that a release changed and a model you edited yourself in `.github/review-gate.yml`. Until now a new pick arrived with the update without a question.
- **The review trial's judges now check a clean pull request instead of trusting it.** A past pull request counts as clean because no defect was known, and some hold one nobody noticed. When a judge confirms a real defect there, blocking it now counts as right and passing it as a miss. A finding about something the base branch already had now counts as a false positive. A trial's false blocks and misses therefore don't compare with those of a trial run before this release.
- **The review tiers move to the 5.6 models.** The routine review now runs `claude-sonnet-5-6` at medium effort and the deep review `claude-opus-5-6` at high; the backup stays `claude-opus-5-5` at high. On 85 past commits with known defects, the old routine setting let 34 through, 25 of them serious, and the new one let 2 through, 1 of them serious, at about a third of the cost per review. The new deep setting lost fewer points than the old one at about 30% less. An update asks before it moves your project to them, and [every result and the reason for each pick](https://github.com/starfoxcom/bindwright/blob/main/docs/review-model-trials.md) is on the trials page. Own docs to check: `claude-fable-5-2`, `Fable 5.2`.

### Removed

- **Three guide files in `docs/` that nobody opened.** `docs-audit.md` is now `/bindwright:docs-check`, and `comment-audit.md` and `test-audit.md` moved into the two rules above. An update lists your copies and asks before it deletes them.

### Fixed

- **The rule on slow commands no longer asks for a timeout the shell refuses.** It told the assistant to retry at 780 000 ms, but the default limit is 600 000. A longer command now runs in the background. Own docs to check: `780 000`.
- **Three descriptions of this project say what is true again.** The guide to the `~/.claude` files named a guard mod that was removed, and its file tree left out three mods, the builder agent and the reply style. The tree now points to the mods' own guide for that list. The contributing guide said every pull request waits for the maintainer's approval, when that holds only for pull requests from outside. The README's folder list was missing the worker that adds up the opt-in review counts.
- **Checking a PowerShell command no longer takes gigabytes of memory.** Each PowerShell command the guard hooks read could use up to 2.5 GB for about a second on Node 24, since Node spent it optimizing one very large function of the PowerShell parser. It now stays near 100 MB and takes about a tenth of a second, on every Node version from 18 to 26, and reads commands the same way as before.
- **A session now reminds you that away mode is still on when you type at the computer.** The facts line only noted that you could type `/bindwright:back`, so replies kept it to themselves. It now asks for one line in the reply that says away mode is on and how to end it. Messages from the phone and `/bindwright:back` itself get no reminder (session-facts 1.10.1).
- **Asking the mod version check for its help no longer opens a browser page.** `python tools/mod_version_check.py --help` handed `--help` on to `git merge-base`, and on Windows git answers that by opening its HTML manual. The script now prints its own usage, and refuses any other option instead of passing it to git.
- **The engine tests no longer fill the temp folder.** Some update tests built a throwaway bound repo in the system temp folder and never removed it: one run of `update.test.js` and `update-trailing-record.test.js` left 49 repo copies, and a week of runs on one computer left 2,506 of them, 7 GB in 229,000 files. The shared test helper now removes every repo it made when the test file's process exits, a failed test's included.

## [v8.26.0] — 2026-12-21

You can now see when away mode is on, setup can plan a roadmap with you, and updates and reviews stop in fewer places they should not.

### Added

- **You can see that away mode is on** (#2130). While `/bindwright:away` is on, every open session shows a yellow row above the prompt with the day and time you left and the command that ends it, `/bindwright:back`. On the phone, which shows no rows, the State line at the end of a reply says it instead, and so does `/session-facts phone`. Until now only Claude was told, so away mode could stay on for hours after you were back (`session-facts` 1.10.0).
- **The landing page shows away mode (#2077).** A section after "What changes" says what `/bindwright:away` does when you leave the computer: each session finishes what it can without you, holds what needs you and closes at a good stopping point.
- **Setup offers a roadmap (#2067).** When the work lives in GitHub issues, setup asks whether the project wants a `ROADMAP.md`: its milestones in the order they ship, each with a rough size, how firm it is and what the running product must show when it is done. On a yes it writes the file with you, and a new section in `tracker.md` gives each milestone a parent issue, keeps the board, when there is one, in the file's order and parks new ideas at the end. A project set up before this gets the question once, at its next `/bindwright:update`.

### Fixed

- **The review workflows start on a runner whose system git config they cannot open (#2135).** On a self-hosted runner that had turned that file off (`GIT_CONFIG_NOSYSTEM=1`, or `GIT_CONFIG_SYSTEM` set to another file) and also denied the runner's user access to it, the step that switches git hooks off stopped with "Permission denied" and no review ran. The step now leaves out a system config only when it tried to open that file and could not. Any other git error still stops it, since a later git call could then run a hook from the file. The 8.25.3 notes said a config file git may not open is skipped, which holds for the user's own config only.
- **A release description that Markdown would not show is refused.** The changelog script accepted a description that opens as a link or footnote definition, such as `[label]: https://example.com`, so the release section opened with nothing to read. It now refuses one like any other line that opens a Markdown block. A sentence that opens with an ordinary link still works.
- **A public roadmap that names no repo is caught.** `advanced.publicRoadmap` takes a repo, but accepted a project board such as `<owner>/13` without a word, and the update then wrote the roadmap's script for a repo that does not exist. Bindwright now refuses a public roadmap that names the project's own board, and `/bindwright:update` and `/bindwright:doctor` ask GitHub whether the repo exists and say what to change when it does not.
- **A push from another repo's folder is no longer taken for a push to your open pull request.** While a pull request is open, the ci-watch mod (1.16.4) holds a push that changes it until the research is done. A plain `git push` from another clone was held too, because the push names no remote. The mod now checks every remote that clone could push to, and lets the push go when none of them is the pull request's repo.
- **Moving an open update pull request to a newer release needs no new research.** When a push leaves the pull request changing only files the bind record holds back, each at the text the record keeps, beside Markdown docs edited in place, ci-watch lets it go, as it does when such a pull request opens.
- **The facts line no longer shows the wrong hour right after a mod reloads.** A prompt sent while the session-facts mod (1.9.1) was still starting got the time in UTC and a context figure measured against the wrong size, and the reply copied both. The prompt now waits for the start to finish, which takes a moment.
- **A short GitHub outage no longer ends a review.** When GitHub answers the review gate with a server error, or the connection drops, one failed answer no longer turns the gate red and leaves someone to run the review again by hand. The gate asks for a read again after 2 and 5 seconds. For a write, it reads the check again first and works from what it finds there, so it never puts an old result over one another review wrote in the meantime. It tries three times in all, and a call GitHub refuses still fails at once.
- **`/bindwright:update` no longer asks for a command Bindwright's own guard refuses.** To move an open workflow pull request to a newer release, the skill first put each file back with a form of `git checkout` that the tool-rules guard stops. That step is gone, since the update already recognizes a file that still holds an earlier release's text. The command it gives for reading the last commit's bind record is no longer refused in Git Bash either. A test runs every command the skills and templates quote through the guard, so the next one fails before a release.
- **An update no longer offers to take a newer mod back to an older version** (#2138). A mod installed from a newer release or a branch than the one the helper holds used to read as edited, and `/bindwright:update` offered to update it with yes first, which would have replaced and removed its newer files. Such a copy now reads as `newer`: the update names both versions in one line and offers nothing, and `home.py update-mod` leaves it as it is.

### Security

- **A hook the runner's git config includes for one folder alone is switched off in the review's extra folders too (#2135).** The API-credits review makes a worktree and the template check makes a clone, and there the hook names were read only once, under the job's own settings. A hook from a config file those settings hide, brought in for that folder with `includeIf "gitdir:..."`, stayed on. Both folders now get the same two reads as the checkout. On Windows a hook whose name is not valid UTF-8 still gets no switch of its own, and the workflow's header says so.

## [v8.25.3] — 2026-12-20

The review jobs now also switch off a git hook that a self-hosted runner's own config defines without a name, which Git 2.54 runs.

### Security

- **The review jobs switch off a git hook that a self-hosted runner's own config defines without a name (#2099).** Git 2.54 runs a hook set in a plain `[hook]` section, and the search by name could not find one, though the comment in the workflows said Git 2.54 was covered. The switch is now always written. Git 2.55 and later ignore such a section, and no pull request could set one up. This also corrects the note of v8.25.2: a git config file with broken syntax already stopped the review in v8.25.1. What v8.25.2 added is that git's default config files are checked too when the runner points git elsewhere, and a file git may not open is still skipped.

## [v8.25.2] — 2026-12-20

The review jobs switch off every git hook a self-hosted runner's own config defines, and an update no longer asks you to settle a clash that your git-ignored file already settled.

### Fixed

- **An update on an older branch no longer asks you to settle a clash your git-ignored file already settled.** `.claude/settings.local.json` is the usual one: every branch shares that one file, so it can already hold a release's change while the branch's record is older, and the update then staged a conflict over lines Bindwright itself had changed. The update steps now say how to recognise that and leave your file alone. When a line of yours could be a reworded copy of one the release removed, such as a permission dropped for safety, you are still asked.

### Security

- **The review jobs find every git hook a self-hosted runner's own config defines, and switch it off (#2099).** The jobs already turned hooks off by name in each PR checkout, but the search skipped a hook with an empty name, one whose name is not valid UTF-8, and one that sits only in git's default config files while the job points git elsewhere. The folders the jobs make from that checkout now read the names again before any file is written there, so a hook the runner's config adds for such a folder alone is off too. No pull request could set such a hook up; it took an unusual config on the runner. Keep `parallel` and `command` keys under a hook event's name, and on Git 2.54 any hook, out of a self-hosted runner's git config, since the checkout step itself runs before the switches are written. A git config file on the runner that git cannot read now stops the review instead of going unnoticed.

## [v8.25.1] — 2026-12-20

An update on main no longer mistakes a workflow file Bindwright shipped there for an edit of the project's own.

### Fixed

- **An update on `main` no longer reports a false conflict on a workflow file that shipped there on its own (#2105).** Under gitflow a workflow file reaches `main` in a pull request that leaves the bind record out, so `main`'s record stays older than the file, and the next update there read Bindwright's own text as the project's edit. When the file equals, to the character, a text `develop`'s newer bind record names for it, the update now takes that text as the base, so the file moves to today's text. A file with any edit of the project's own is merged as before.

## [v8.25.0] — 2026-12-20

v8.25.0 stops updates on older branches from reporting false conflicts on git-ignored files, has /bindwright:update make the paired edits a project's own rules ask for, keeps git hooks off in each review checkout's own config, and lets the changelog compile write the release description.

### Added

- **The changelog compile writes the release's one-sentence description (#2088).** `changelog_compile.py` takes `--description "<one sentence>"` and writes it as the first paragraph under the new dated heading, so a release no longer needs a hand edit after the compile to say what it gives users. It refuses an empty or multi-line description without writing anything, and a release without the option compiles as before. `releases.md` names the option.

### Changed

- **`/bindwright:update` now looks for project rules that pair a change with another edit.** When a project's own rules ask for an edit elsewhere whenever certain files change, such as a CI doc that must change with any workflow edit, or a `LINT.IfChange` block names another file, the update lists each rule that a file it changed matches and makes that edit in its PR on a yes, so a review holding the project to the rule no longer blocks the update's PR for a missing edit.

### Fixed

- **The changelog compile names the right line when it refuses an entry under `[Unreleased]` (#1930).** An unknown heading or a stray line left under `[Unreleased]` in `CHANGELOG.md` was reported by its place inside that section, such as "line 1", so the line it named was the file's title. It now names the line in `CHANGELOG.md` where the problem sits. Fragments in `changelog.d/` were already reported by their own lines.
- **The layout check no longer reports wrapped inline text as overlapping.** An inline element that wraps onto a second line, such as a long code span in a paragraph, was measured as one box covering every line it sits on, so any other inline element on those lines read as an overlap. The check now measures each line of an element on its own and reports an overlap only where two of those lines meet; on the changelog page that removes 30 false findings and leaves none.
- **An update on an older branch no longer reports a false conflict on files git ignores.** A file git ignores, such as `.claude/settings.local.json`, stays as it is when the branch changes, so it already holds what the clone's last update wrote. An update now takes that file's base from the record that update kept in git's folder, instead of from the older record a branch cut before it carries, so a hotfix branch's update no longer stages a copy under `.bindwright/incoming/` for a file with nothing to merge. The clone's record counts only for the files its update settled (added, updated or merged, or left unchanged while the file held today's text or was decided on the clone's own base), which a list it writes after its last file names, so a record from an update that stopped part way or from an earlier release, and a file left in conflict, are never taken from it. A file held back for a later PR comes off that list, and the hold puts back the base the update really used; setup removes the list, and an ignored file the repo no longer holds, which git removes when it leaves a branch that tracks the file, is not taken from it either. The branch's record is then used as before.

### Security

- **The review jobs keep git hooks off in each PR checkout's own git config too (#2084).** The workflow-wide switches did not reach every git call: steps that clear the environment and the review action's own git wrappers drop them, and a hook the runner's git config defines under an event's name could narrow an event's switch. Each job that checks out a PR now writes the hook switches into that checkout's own config, with one more for every hook the runner's config names, read both from the job's settings and from the user's own config folder. A hook in the runner's config therefore never runs inside a PR's tree while the job's tokens are in reach.

## [v8.24.0] — 2026-12-20

v8.24.0 adds a changelog to the page, listing every release with a one-sentence description and its changes.

### Added

- **The page has a changelog (#2082).** A new "Changelog" link in the page's menu, "Novedades" in Spanish, opens every Bindwright release, newest first. Each release shows its version, which links to itself, its date, a line counting its changes by kind ("4 new features, 1 security fix") and a one-sentence description, and each change unfolds from its one-line headline. The Spanish page translates the headings and counts and keeps the entries in English. The release step rebuilds the page from `CHANGELOG.md`, so it never falls behind, and every release in the file now opens with its one-sentence description.

## [v8.23.0] — 2026-12-19

v8.23.0 adds `/bindwright:away` and `/bindwright:back` for stepping away from the computer, fills the Claude app's task panel over Remote Control, keeps a record of what temp-sweep deletes, and switches git hooks off across the review workflows.

### Added

- **`/bindwright:away` and `/bindwright:back`: one command when you step away from the computer** (#2073). `/bindwright:away`, with an optional note, tells every Claude Code session on this computer that you left. Each session keeps to the tasks it already has, holds work that needs you and starts that task's name with "On hold:", keeps its task list current, since the Claude app shows it as the session's progress over Remote Control, files new work it finds on the way as an issue instead of starting it, and runs `/close-session` once every task is done or held, after three work turns in a row with nothing finished, or when the usage limits ask, so an unattended session neither stops early nor works on without end. `/bindwright:back` ends it and sums up what merged while you were away, what is held for you and which sessions closed. Both run only when you type them.
- **`session-facts` 1.9.0 says where each prompt came from and whether you are away.** A prompt sent through Remote Control adds `| via phone` to the facts line. While `/bindwright:away` is on, the line of each session drawn in the terminal or an app names the time you left and carries the away rules, so a session started during the absence follows them too while a scripted `-p` run never gets them, and a prompt typed at the computer notes that you can type `/bindwright:back`. The rules are the mod's own text: the away file holds only when you left, your note and the sessions messaged, so nothing written into it can steer a session.
- **`tasks` 1.14.0 fills the Claude app's task panel over Remote Control** (#2078). The app draws its task panel only from the task calls it sees while connected, so tasks made before you opened the session on your phone never showed there, and a held task looked like one nobody had started. On the first prompt after one arrives from the app, once per session, the mod now asks the session to announce each open task again under its own number, a held one marked `On hold: `, and each task in progress as started. An announce changes nothing in the list and never lifts a hold, and its hold help asks for subjects that start with `On hold: ` while a task waits, so the phone shows the computer's open tasks with their states and holds. A phone that reconnects later in the same session is not told again.
- **temp-sweep keeps a record of what it deletes and of what its next clean would delete (temp-sweep 1.2.0, #2070).** Each folder a clean removes gets two lines in `deleted.jsonl` in the mod's data folder: one before it goes and one after, saying whether it was deleted, partly deleted or left, with when, the session and project it belonged to, its size, when anything in it was last written, and its five largest files, so it shows afterwards what went and what kind of data it was. Past 1 MiB the log moves to `deleted.1.jsonl` and a new one starts, and a clean that cannot write it deletes nothing and keeps showing the space as freeable. Each measure, every 30 minutes, and each clean rewrite `pending.json` with the folders the next clean would remove and the same details, so they can be checked before they go; it says whether the list is complete.

### Security

- **The review workflows switch git hooks off workflow-wide (#2066).** A hook in a self-hosted runner's own git config, a hooks folder or a hook defined in config, could run inside a pull request's tree while the job's tokens were in reach, since only two commands of each workflow switched hooks off. Both workflows now set, in a workflow-wide `env:` block that reaches every step that keeps the job's environment, every action and the reviewer's own git calls, `core.hooksPath` to `/dev/null`, which keeps every hook in a hooks folder from running, and `hook.<event>.enabled` to false for 13 events: `pre-commit`, `pre-merge-commit`, `prepare-commit-msg`, `commit-msg`, `post-commit`, `pre-rebase`, `post-checkout`, `post-merge`, `pre-push`, `reference-transaction`, `pre-auto-gc`, `post-rewrite` and `post-index-change`, the ones a commit, checkout, merge, rebase, push, garbage collection or index update fires. Git switches hooks defined in config off one event at a time, so a hook defined in config for any other event git defines (`git help hooks` lists them all) stays on; these workflows run no command that fires one, and a project that lets its reviewer run more should keep such hooks off its runner. The project's own pre-screen checks and the template check start from an empty environment, so the block does not reach a git call they make (#2074). The switch for hooks defined in config exists from Git 2.55: Git 2.54 runs such hooks but cannot switch them off, so keep a runner on 2.54 free of them.

## [v8.22.0] — 2026-12-19

v8.22.0 shows the temp-sweep row at any size, fixes how the reviews read tables and the base branch, leaves commands that cannot run on Linux out of the cloud stop checks, and restores the review config without running git hooks.

### Changed

- **The temp-sweep row shows the temp space at any size, in MB below 1 GB (temp-sweep 1.1.0, #2062).** The row above the prompt appeared only once Claude Code's temp space passed 20 GB, and printed every size in GB to one decimal. It now shows at any size by default, with a size under 1 GB in whole MB, so a few MB read as "12 MB" rather than nothing. `warnGB` now defaults to 0 and accepts 0; a value above 0 brings back the threshold for anyone who wants one.

### Fixed

- **Both review prompts say a pipe in backticks still ends a table cell.** The prompts said a 🔴 or `Blocking` is safe inside inline backticks on the same line. The gate splits a table row on every unescaped pipe the way GitHub draws it, code spans included, so a clean review that put a code span holding a pipe and then a 🔴 at the start of the next cell was blocked. Both prompts now say so and keep 🔴 out of table rows. Own docs to check: `inside inline backticks on the same line`.
- **Both review prompts say a line right after a table is one of its rows.** The gate reads a table as running up to the next blank line, so on a line written straight under a table a pipe inside backticks still ends a cell, and a 🔴 opening the next cell blocks, as in a code span such as `x | 🔴 race`; the same line after a blank line passes. The prompts said to keep 🔴 out of table rows but not that such a line is one, so a clean review that wrote it there was blocked. Both prompts now say so. Own docs to check: `keep 🔴 out of table rows`.
- **The routine review reads the base branch by its full name.** The restore, every pre-screen diff and the reviewer's own `git diff` instruction use `refs/remotes/origin/<base>`, since a tag named `origin/<base>` resolves before the remote branch. Own docs to check: `origin/$BASE_REF`, `origin/$BASE...HEAD`, `second try without hooks`.
- **The cloud stop checks leave out commands that cannot run on Linux.** Setup no longer puts a lint, type check or test command that runs only on Windows or macOS into `.claude/stop-checks.txt`, where a cloud session, which runs on Linux, would fail it on every turn; it leaves a comment saying why instead. Setup also lists any setup or code generation step the checks need before them, keeps the list within the hook's 30 minutes, and the project's `CLAUDE.md` now says a command added later goes in that file too.
- **An update that adds a file opens its pull request without a research round when the file holds the release's text (ci-watch 1.16.3, #2044).** When an update adds a file the base's bind record does not name yet, such as a new hook, ci-watch now checks it against the text the update's own bind record keeps for it, and when the two match it treats the file like the rest of the update, so the pull request opens at once instead of asking for five web lookups first. An added file the project changed after the update wrote it still asks for them.

### Security

- **The reviews restore the base branch's config without running git hooks.** Before the paid first attempt, both review workflows copy the base branch's `.claude`, `CLAUDE.md`, `.husky` and other config paths into a working copy of the PR. Git hooks ran while that copy was built and on the first checkout of each path, so on a runner whose git config points `core.hooksPath` at a folder the PR controls, the PR's hook ran with the API key in its environment. Both now run without hooks, and the retry that ran without them is gone. Paths are listed with `ls-tree -r`, so a base path that holds an empty tree is skipped as the official action skips it.

## [v8.21.1] — 2026-12-18

v8.21.1 fixes the review gate's reading of tables inside blockquotes and list items.

### Fixed

- **The review gate reads tables inside blockquotes and list items (#2037).** A table quoted with `>` or inside a list item was read only by the older table rule, which takes a pipe inside backticks as part of the code span, so a 🔴 opening a cell after such a pipe passed there. Now the gate also reads each line with one, two and up to 16 of its leading quote and list markers dropped, lets the header row be any of those readings, and blocks on a 🔴 opening a table cell in any of them. Each reading only adds rows, so nothing the gate blocked before passes now. A table nested past 16 markers, or one whose body rows need a different number of markers dropped than its delimiter row, can still be missed.

## [v8.21.0] — 2026-12-18

v8.21.0 gets cloud sessions ready to work, with the project's checks run before each turn ends, offers Claude Code's Bash sandbox in setup, tightens the shipped allow lists, and fixes several review gate and deep review misses.

### Added

- **`CLAUDE.md` says what a cloud session keeps and loses (#1968).** A new Cloud sessions section, in projects on GitHub whose assistant files are committed, tells a session on Claude Code on the web that it keeps the repo's rules and skills and, in a session with that repo alone, its hooks and deny and ask rules (allow rules need workspace trust there) but none of the computer's mods, personal instructions or memory, that a pre-commit gate the project chose is not active there unless the cloud environment turns it on, and whether the guard hooks and the checks before a turn ends run. It also says that a thread in a claude.ai Project loads `CLAUDE.md` and the rules without a `paths:` header but runs no hooks. Setup's closing summary says the same.
- **A cloud session runs the project's checks before it ends its turn (#1968).** A new project guard hook runs on Stop, only in cloud sessions, where the computer's own hooks and the pre-commit gate are not there to catch a failure. It runs the project's lint, type check and test commands, which setup writes to `.claude/stop-checks.txt`, one per line as they run in a shell, and runs them all within 1800 s; when one fails, the session gets the command and the end of its output and keeps working. After three failed tries in a row it lets the turn end, so a check the session cannot fix never traps it, and the next turn starts with three fresh tries. Local sessions are unchanged. Projects get the hook at their next update, and fill the commands in that file.
- **Setup offers Claude Code's Bash sandbox on macOS, Linux and WSL2 (#1968).** A new computer choice turns the sandbox on for every project, so a shell command that would write outside the project folder or reach a host nobody allowed fails or asks first. Shell commands keep asking for permission as before, on every Claude Code version. GitHub's main hosts go on the allowed list for git and `gh` over HTTPS, and the question names what still asks to rerun outside the sandbox: git over SSH, `gh` on macOS, signed commits, Docker and some build tools, and Bindwright's own commands that write to the home folder. On Linux and WSL2, setup checks for `bubblewrap` and `socat` first and gives the install line when one is missing. `/bindwright:update` asks it once on computers set up before, and `/bindwright:remove` turns off a sandbox setup turned on. Setup changes the sandbox settings only right after a yes, so a sandbox turned off later stays off, and one the user turned on themselves is left alone. Native Windows and WSL1 are skipped, since the sandbox needs WSL2 there.
- **The update lists a project's own docs that still describe a rule a release changed.** A release entry for a change described only in words, such as what the review gate passes or which copy of a workflow a trigger runs, now ends with a sentence starting `Own docs to check:` that names the old wording. `/bindwright:update` searches the project's own files for each name and lists every hit beside that entry, so a project doc that still states the old rule is found before the update PR's review reads it as a finding. Before, the update looked only for changed pins, job, step and script names, which a change in wording never matches.

### Changed

- **The review workflows pin the review action at v1.0.298 (#1913).** On a pull request the action now stops when it cannot restore a configuration file the base branch holds, where it used to go on without that file, and it builds its copy of other people's comments from GitHub's rendered text. The reviews pass their own prompt, so that copy is not used, and every input the workflows pass and every output they read is unchanged. Projects get the new pin at their next update.
- **The shipped allow list no longer approves a destructive flag behind a safe command (#2013).** Rules such as `git diff:*` and `git branch:*` approved every flag after the prefix, so `git diff --output=<file>` could overwrite any file and `git branch -D` could delete unmerged work, all without a prompt or auto mode's check. The read-only rules for `git log`, `git diff`, `git branch` and `git stash show` are gone, since Claude Code's own read-only check already runs their plain forms without a prompt and refuses `--output` and `branch -D`. `git fetch`, `git pull` and `git stash list` are now allowed only in the exact forms the shipped rules and skills run (`git fetch`, `git fetch origin`, `git fetch --prune`, `git fetch --prune origin`, `git pull`, `git stash list`), so a forced refspec or a write flag asks first. `git merge`, `git mv` and `gh pr close` ask first too. The lint, type check and test commands setup adds stay as they were. Own docs to check: `git merge:*`, `git mv:*`, `gh pr close:*`, `git fetch:*`.
- **The project's allow list drops the rules that approved throwing away work, deleting on GitHub or running any code (#1968).** An allowed command skips both the permission prompt and auto mode's own check, and a flag can follow the allowed start of a command. `git checkout`, `git restore` and `git rm` left the list, since they also approved throwing away uncommitted work; so did `gh issue comment` and `gh pr comment`, which approved deleting a comment with `--delete-last`, `gh api`, which approved any write such as a change to branch protection, and `node -e` and `python -c`, which ran any code at all. `git stash` is cut down to push, pop and a plain list, so it no longer approves dropping or clearing stashes, `git remote` to `-v` and `get-url`, so it no longer approves pointing pushes at another address, and `gh issue` to view, list, create and edit, so it no longer approves deleting an issue. These commands now go through the prompt or auto mode's check like any other. Projects get the narrower list at their next update.
- **The architecture and clean-room rules say each rule in plain words (#1968).** Capitalised emphasis such as "NEVER" and "NOT" is gone from them, and the two rules that had no reason now give one, since current models follow a plainly worded rule and tend to apply a shouted one too widely. What each rule asks is unchanged. Projects get the new wording at their next update.

### Fixed

- **The routine review's first attempt no longer runs without a config file the base branch holds (#2008).** Before the attempt paid from the API credits runs, it copies `.claude`, `CLAUDE.md`, `AGENTS.md` and the other config paths from the base branch, so the pull request's own versions never reach the reviewer. A copy that failed used to pass for a file the base lacks, and the review went on without it. Now a base branch that cannot be read, or a held path that still cannot be copied after a second try with hooks turned off, stops that attempt with a warning that names the path, and the review action's attempts take over, as the action itself has done since v1.0.298. A path the base truly lacks is still skipped.
- **The deep review's first attempt no longer runs without a config file the base branch holds (#2030).** Before the attempt paid from the API credits runs, it copies `.claude`, `CLAUDE.md`, `AGENTS.md` and the other config paths from the base branch, so the pull request's own versions never reach the reviewer. A copy that failed used to pass for a file the base lacks, and the review went on without it. Now a base branch that cannot be read, or a held path that still cannot be copied after a second try with hooks turned off, stops that attempt with a warning that names the path, and the review action's attempts take over, as the routine review has done since #2008. A path the base truly lacks is still skipped.
- **A gitflow project missing `develop` on GitHub gets it in auto mode too (#2012).** The review gate script creates `develop` at the head of `main` when GitHub lacks it, but in auto mode the classifier refused to let the session run the script, since the project's deny rules refuse the session a push to `develop` and the script's create read as a way around them. So the project never got `develop`, and its later work had nowhere to cascade. Now the script's own report of a missing `develop` says the person runs it, as `! bash .github/scripts/setup-review-gate.sh`, which creates `develop` and protects both branches. The first setup PR's rule, `/bindwright:update` and `/bindwright:doctor` hand that line to the person instead of running it, and the session runs the `--check` afterwards. Every other run of the script stays the session's. Own docs to check: `the script creates it at the head of`.
- The merge rules for a PR reviewed locally, and for a gate repair, now say `--match-head-commit` needs the full 40-character SHA that `git rev-parse HEAD` prints. gh refuses a short one, so the first merge failed before the session retried with the full SHA.
- The review gate reads a review's tables the way GitHub draws them: in a real table (a header row above a delimiter row with as many cells), a row splits on every pipe a backslash does not escape, code spans included, so a 🔴 that opens a cell after a pipe inside backticks now blocks, as the 🔴 GitHub shows there. A table row quoted in backticks on any other line still reads as one code span.
- **A held-back workflow pull request that also edits a doc opens without a research round (ci-watch 1.16.2, #2005).** When an update holds a workflow file back for a later pull request and that pull request also edits a Markdown doc in place, such as one that names the check titles the new workflow writes, ci-watch now treats it like the rest of an update, so it opens at once instead of asking for five web lookups first. Every held file must still match the text the update held back, and a new Markdown file still asks for the lookups.
- A deep review asked for an older commit, finishing its hold after the review of a newer push had started (or re-run by hand), no longer cancels that newer review and leaves the new head waiting on a deep result that never comes. Each held commit now has its own review group, so only a newer request for the same commit replaces a review in flight.
- **A deep review now reviews the commit it put on hold (#1979).** It used to read the PR's head again once it started, so a push in between left the new head without the hold, and a deep review asked by hand could show the gate green on the routine review alone until its verdict landed. Now the hold, the review and the verdict all name one commit, and a later push gets its own checks.

## [v8.20.0] — 2026-12-17

v8.20.0 makes the shared PC seat a hard 15-minute turn and fixes the commit message check, the review gate's reading of blocking reviews, and setup's branch pushes.

### Changed

- **The shared PC seat is a hard 15-minute turn, background tasks included (shared-pc 1.3.0).** A seat's turn starts when it is granted. Once it is over and another session waits, the seat passes at once, whatever the holder still runs, so a long background job no longer keeps everyone else waiting. When a background task was still running as its seat passed, or started after its seat had passed, its session is woken once with a prompt to stop the task or split the work into pieces that each fit one turn, and its heavy commands and holds are refused until that task ends (its notice, `TaskStop`, or releasing the PC). A hold taken while nobody waited keeps its own end, itself at most 15 minutes away; one asked while others wait ends no later than the turn they wait on, and a hold over work that still runs ends back as that work. The band turns yellow once the turn is over, instead of after 30 minutes.

### Fixed

- **The commit message check holds a subject to 72 characters in all.** It used to count only the description after `type(scope): `, so a subject could run past the 72 characters the git rules allow. Merge, revert and fixup subjects that git writes still pass at any length, and the error message now names the limit. This fixes all four hook managers.
- **The review gate no longer passes a review that called itself blocking earlier on.** A `🟢 LGTM` last line used to pass over an earlier `**Verdict**: 🔴 must fix` line or a 🔴 opening a table cell, and a last line such as `🟢 LGTM with caveats` passed too. Both now block. Read against this repo's last 2,872 review verdicts, the change turns no passing review into a block.
- **Setup pushes the long-lived branches GitHub lacks itself.** The deny rules setup writes refuse every push that names `main` or `develop`, creating them included, so a new project's first branch had to be pushed by hand and `develop` never reached GitHub. Setup now pushes each missing one before it writes those rules: an empty repo's first commit as `main`, made from git's empty tree so nothing staged is published, then, under gitflow, `develop` from `main`'s head. It never creates `main` from `develop` and never publishes a repo's existing commits, since gitflow cuts `develop` from `main` and publishing history stays the user's call: its closing summary gives the push still owed. Each push names only the branch it creates and sets no upstream. For a project already set up without one of them, `.github/scripts/setup-review-gate.sh` creates a missing `develop` at the head of `main` when `main` is the default branch and no `--branch` names the branches to protect, and only reports a missing `main` or any other missing branch, through GitHub's API, which adds a branch only at a commit GitHub holds and never moves one; that script comes with the AI review, so a project without it still pushes that branch by hand. `--check` reports a missing branch, a failed read of a branch now stops the script instead of passing for a missing branch, and the update tells the next session to run the script once the update merges.
- **A command that only reads a file no longer counts as heavy work.** `grep`, `rg`, `cat`, `head`, `tail`, `less`, `wc`, `ls`, `Get-Content` and `Select-String` are light whatever path they name, as long as the command is one line holding no `$`, backtick, parenthesis, brace, backslash or `#`, since running a command inside another needs a `$`, backtick, parenthesis or brace, and a backslash or a comment can hide a second command, so a heavy pattern that matches a path, such as a profiling folder, no longer makes a read of that path wait for the seat. The example project rule in the mod's heavy list now matches such a folder only when its script runs by itself or through a shell or interpreter the rule names, so an editor opening it stays light. A single `&` now splits a command as `&&` and `;` do, so a heavy job started after a background one waits for the seat.
- **The contributor guide, the PR template, the architecture and clean-room rules and the global setup guides no longer use em dashes** (#1987). Each dash became a colon, a comma or two sentences, so the text a contributor or maintainer reads follows the project's own shipped-text rule. A project already set up gets these lines rewritten at its next update where they are still as setup wrote them; where it reworded them, as in a contributor guide of its own, the update merges the change or stages the new text for it to settle.
- **The starter README and the pre-commit commit message error no longer use em dashes.** Both broke the project's own shipped-text rule, which bans them. A project already set up gets the two README lines rewritten at its next update where they are still as setup wrote them; where it changed them, the update stages the new text for it to settle.
- **The review workflow rule no longer says a PR can't change its own deep review.** It said an edit to `claude.yml` always runs from the default branch's copy, but that holds only for a deep review started by a comment on the PR's conversation: one started from a PR review or a comment on a diff line runs the PR's merge commit copy, and the routine review runs the PR's own copy. Either could write a passing `Review gate` from an edited workflow. The rule now names that opening, which the official review action shares, and says what keeps it closed: push access only for trusted people, and a read of every workflow change from anyone else before it merges. The review tiers rule points to it where it says a PR cannot change the rules of its own review, and the releases rule no longer says every comment-started review runs the default branch's copy.
- **A deep review's verdict can no longer be outranked by its own hold.** The hold and the verdict took their order stamps from the clocks of two different runners, so a runner whose clock ran behind could leave the gate waiting on a review that had finished. The verdict's stamp is now raised above the run's own hold and every stamp the gate already holds for the commit, whatever the clocks say.
- **The review workflows' log messages and check titles drop their em dashes.** Each `::error::`, `::notice::` and `::warning::` line and each skipped-review check title in `claude.yml` and `claude-code-review.yml` now reads as a plain sentence, as the rest of the shipped text does. The verdict line, the review heading and the `@claude review this PR` trigger keep their exact text, since the gate and people's own comments match them.

## [v8.19.2] — 2026-12-17

v8.19.2 makes Lefthook's commit message check refuse a backslash in the scope, like the other three hook managers.

### Fixed

- **Lefthook's commit message check refuses a backslash in the scope, like the other three hook managers.** Its rule wrote the scope's characters as `[a-z0-9_\-]`, and inside brackets a backslash is a plain character, so lefthook alone passed a subject such as `fix(a\b): x`.

## [v8.19.1] — 2026-12-17

v8.19.1 fixes the commit message check, upgrades an old lefthook on Windows, and always asks how many Claude accounts the reviews run on.

### Fixed

- **The commit message check reads only the subject line, and lets git's own messages through.** It used to test every line of the message, so git's merge and revert messages were refused, which left a `git merge origin/develop` half done, and a bad subject passed whenever a later line looked right. All four hook managers now check the first line that is not a git comment, and accept git's `Merge`, `Revert`, `Reapply`, `fixup!`, `squash!` and `amend!` subjects.
- **On Windows, setup upgrades a lefthook older than 2.2.4.** There an older lefthook cuts short every hook command that holds a double quote, so the commit message check refused every commit, good messages included. Setup used to keep any lefthook it found; it now offers the upgrade in its plan, saying what it replaces, and `git.md` names the version a Windows computer needs.
- **Setup asks how many Claude accounts the reviews run on, even with the recommended answers.** Picking "Recommended for everything" used to take one account without asking, so someone with two or more accounts got the token command for one. The count has no safe default, so setup now always asks it when the reviews use the subscription.

## [v8.19.0] — 2026-12-16

v8.19.0 lets the close-session check count a renamed hand-off and offers the newer project kinds to a project saved as other.

### Changed

- **The close-session check counts a hand-off moved to its new name, not only one the file-writing tool wrote (#1955, skill-check 1.3.0).** A project that keeps its hand-off in a dated file was warned at every close when the session renamed the last file and edited it through the shell. A contract step can now name a file pattern (`orFile`): the step counts when a file in the project's root folder with a matching name was modified since the skill started and one of the run's own tool calls named it, so a hand-off a checkout or merge brought in does not count. The hand-off step uses it; each project takes the new step at its next update.

### Fixed

- **An update now offers the newer project kinds to a project saved as other (#1954).** A project whose review-counts kind was saved as other before 8.18.0 kept it through every update, since the update asked only projects with no kind saved. The update now runs setup's help for other once for such a project, so it can pick one of the newer kinds, describe itself, or leave the counts; a kind picked since, or other with the person's own words, is not asked again.

## [v8.18.0] — 2026-12-16

v8.18.0 adds five more project kinds to the review counts, with help picking one.

### Added

- **Five more project kinds for the review counts, and help picking one (#1950).** Setup's counts question now offers mod or add-on, desktop app, data or ML project, embedded project and research project beside the first six, and the community page names each one in English and Spanish. Answering "other" makes the agent read the project and suggest the two or three kinds that fit best; when none does, the person's own words are kept as a label in `counts.json` on their computer and never sent, since the page shows kinds only.

## [v8.17.1] — 2026-12-16

v8.17.1 lets an update that saves a new answer open its pull request without a research round.

### Fixed

- **An update that saves a new answer opens its pull request without a research round (ci-watch 1.16.1, #1946).** When an update also changes the project's saved answers or its list of owned files, as keeping no changelog does, ci-watch now treats those two files like the rest of the update, so the pull request opens at once instead of asking for five web lookups first. A file the update adds under `.bindwright/` still asks for them.

## [v8.17.0] — 2026-12-16

v8.17.0 lets ci-watch watch workflow runs, lets a project keep no changelog, lets the review trial test a draft review guide, and names the project each runner set serves.

### Added

- **ci-watch watches a workflow run as well as a pull request (#1845).** A release build, a `gh workflow run` dispatch or a `gh run rerun` now wakes the session once when the run finishes, with its conclusion and the jobs that failed, or once when it is still running past the watch's time limit, so no session falls back to polling a run in the shell. `gh release create`, a dispatch that prints its run's link and `gh run rerun` start the watch by themselves, and the `watch` tool takes a run id for any other run (ci-watch 1.16.0). The tasks mod's keep-going prompt and session-facts' fresh-start suggestion now count a watched run as a wake on its way, as they do a watched PR (tasks 1.13.2, session-facts 1.8.1).
- **A project can keep no changelog.** Setup asks "Keep a changelog?" when a repo with commits has no `CHANGELOG.md`, and a no saves `"changelog": false`: the bind then writes no `CHANGELOG.md`, no `changelog.d/` folder and no fold script, and no rule, release step or session-close step points at a changelog. An update of a project that owns a missing `CHANGELOG.md` offers the same answer before it runs (#1928).
- **`/bindwright:review-trial` can test a draft review guide.** Name a draft of `.github/review-guide.md`, such as one with a new checklist item, and the trial runs today's review model and effort twice on the same past pull requests: once by today's guide and once by the draft. The report says whether the draft caught more known findings or only added false blocks, so a checklist change is measured before it merges.
- **The runners row names the project each runner set serves (runners mod 1.4.0).** A row now reads `runners on (my-game)`, so a session of an unrelated project can tell what the runners are for. One entry can serve several repos: give `repo` a list in `runners.json`, or `/runners add ci Runner.Listener me/my-game,me/tools`, and the row names each and counts online, busy and queued runners and the next scheduled run across all of them.

### Changed

- **The review trial says "within noise" instead of naming a winner by chance.** `/bindwright:review-trial` now gives each candidate's margin over today's setting, and calls it ahead or behind only when an exact sign test over the pull requests puts it below 5% over at least two rounds; a one-round trial, or one with fewer than six pull requests that both arms finished in every round under every judge, says it is too small to decide. One judge also re-scores some reviews, and the report says how often its verdict changed. A pull request every candidate failed is listed for you to check and left out of the ranking, since that usually means the case or its recorded outcome is wrong.

### Fixed

- **A session running heavy commands back to back no longer keeps the shared PC from the line.** The seat still stays a minute after a heavy command ends for the same session's next one, but when another session waits, that next command goes to the back of the line and the waiting session gets the seat, as a renewed hold already does. A session running when the mod updates gets this once its hooks reload, and works as before until then. The `pc` tool's description also says that a script run through a shell reads as light unless its command ends with `# shared-pc: heavy` (shared-pc 1.2.1, #1931).

## [v8.16.0] — 2026-12-15

v8.16.0 marks review counts that come from local review rounds and moves each pull request's changelog entry into a file of its own.

### Changed

- **The anonymous review counts say when they come from local review rounds.** A project with local review on now marks its sends as local, so the page can tell its counts apart from CI-reviewed ones. Nothing else in a send changes, and a project with CI reviews sends exactly what it did before.
- **The page's project bars say which projects were reviewed locally.** A project whose review counts come from local review rounds, instead of CI reviews, shows "Local review" under its name, or "Partly local review" when only some of its checked pull requests did.
- **Each pull request writes its changelog entry in a file of its own.** Projects that version their releases now get a `changelog.d/` folder and a fold script, `.github/scripts/changelog_compile.py`, so two pull requests open at once no longer conflict in `CHANGELOG.md`. A release runs the script before it bumps the version: it folds every fragment, and any entry still under `[Unreleased]`, into the dated section, in the heading style the project's last release used. An update keeps `CHANGELOG.md` as it is. Projects whose assistant files stay on one computer, and projects that live only on this computer, keep adding entries under `[Unreleased]`.

## [v8.15.0] — 2026-12-14

v8.15.0 counts local review rounds for projects with no CI review and fixes a few local-only setup and size check misses.

### Added

- **A project with no CI review counts its local review rounds in the review counts (#1903).** Its two local reviewers' verdicts on each head are logged inside the clone's `.git` folder, and the counts on a computer that shares them read that log, so its merged pull requests are no longer all counted as having skipped the review. Its counts start at the first logged round, so pull requests merged before it are not sent at all.

### Fixed

- **A local-only setup keeps the release check and FindWright's folder out of git too.** With `localOnly` on, `.github/scripts/version_check.py` (which only the assistant's version hook runs) and the `.findwright/` folder no longer show up in `git status` as files to commit.
- **The size check finds a lizard you already installed with pipx or Homebrew.** When the `lizard` command on your PATH runs from a virtual environment (pipx, Homebrew's `lizard-analyzer`, or a venv of your own whose folder is on PATH), the size check loads lizard from there, and setup no longer installs a second copy.
- **A commit into another repo no longer waits for the task list.** The tasks mod held every `git commit`, including one into a scratch repo outside the project, until the list changed. It now lets one through when the command names that repo by its full path, as `git -C <full path> commit` or `cd <full path> && git commit` do; a relative path, or any command it cannot follow, still waits. Commits in the project and in its linked worktrees still wait as before (tasks 1.13.1, #1908).

## [v8.14.2] — 2026-12-14

v8.14.2 makes the layout check find every browser it started, keeps temp-sweep off folders still in use, and pins the review action at v1.0.296.

### Fixed

- **The layout check finds the browsers it started on every `ps`, and under any terminal width (#1901).** On macOS and Linux it listed processes with both columns in one `-o`, which a `ps` that follows POSIX reads as a single column, and without `-ww`, so an exported `COLUMNS` cut each command line short; either way it could miss a browser it left running and its profile folder. Each column now has its own `-o`, and the command line is read in full.
- **temp-sweep keeps the temp folder of a session held by a Claude Code process that writes no session record (temp-sweep 1.0.1, #1884).** It now lists this user's running Claude Code processes, read by each program's own name rather than its arguments: the native `claude` binary or a process titled with a bare version, and Node or Bun running the npm package or an editor extension's bundled copy, while the Desktop app's own processes are left out, and a process with no record counts toward the oldest start the way a recorded one does, so an outdated copy an editor extension bundles no longer leaves its session's folder unprotected once idle. Where the list cannot be read, such as under BusyBox's `ps`, the session records alone decide, as before.

### Security

- **The review workflows pin the review action at v1.0.296 (#1834).** That release updates the action's dependencies that had published security advisories, writes the configuration it restores from the base branch with that branch's `.gitattributes`, and keeps Claude's file tools out of Mix's home directory. Every input the workflows pass and every output they read is unchanged. Projects get the new pin at their next update.

## [v8.14.1] — 2026-12-11

v8.14.1 stops a hand-off PR in a project with AI review off from waiting for research.

### Fixed

- **A hand-off PR in a project with AI review off no longer waits for research (ci-watch 1.15.1, #1892).** A PR of only Markdown, images and fonts opens without the five lookups when the review gate would pass it without a review, but the check read the gate's own settings to decide, so in a project with no review gate at all every session hand-off or docs fix had to do the lookups first. A base branch that holds none of the gate's files now counts the same files as passing, outside the paths a review always covers (`.claude/`, `CLAUDE.md`, `AGENTS.md` and the like), which still need the lookups. A base that holds only some of the gate's files, or that GitHub cannot read, still needs them.

## [v8.14.0] — 2026-12-11

v8.14.0 gives ci-watch an event log of each watch and wake, and fixes a settled PR that could lose its wake for good.

### Added

- **ci-watch keeps an event log of each watch and wake (ci-watch 1.15.0, #1888).** A PR that never woke its session left no trace of where its wake went missing, since the state file keeps only the current watches. Now each session's `mods-data/ci-watch/<session>.log` gets one line for each watch that starts, is kept or is dropped, each one that settles, each wake that is held, sent, carried on a tool result, refused or skipped, and each turn and load, with the reason and the load that wrote it. The file keeps its newer half past 256 KB and is swept with the session's other files two days after the session's last write.

### Fixed

- **A PR whose checks settled could lose its wake for good (ci-watch 1.15.0, #1888).** Right before waking, the poll reads the saved file to see whether another loaded copy of the mod already woke the session for that PR. Any save landing while it waited, such as a slow poll overlapping the next one or another hook's save, wrote the settled PR into that file too, so the poll took its own record for another copy's wake and stayed silent, and the PR sat green with nobody told. Each settled watch now names the copy that settled it, and only another copy's record counts as a wake already sent.

## [v8.13.0] — 2026-12-10

v8.13.0 adds temp-sweep, a mod that keeps Claude Code's session temp space from piling up, and deletes a PR's branch when it closes without merging.

### Added

- **A new computer-wide mod, `temp-sweep`, keeps Claude Code's session temp space from piling up (temp-sweep 1.0.0, #1881).** Claude Code keeps a temp folder per session and removes its scratchpad only with the session's transcript, after `cleanupPeriodDays`, so the space can grow by gigabytes a day. At each session start the mod deletes, in the background, the temp folders of closed sessions in which nothing was written for 3 days (`idleDays`). It deletes only a folder it can tie to a session of this config folder whose transcript was not written for those days either and is older than the start of the oldest Claude Code process still running, so a running session keeps its folder when Claude Code's record of its process names it or it was written after that start, which covers `/clear`, and a folder of another config folder is kept. It deletes only for sessions this config folder ran, from a journal the mod keeps itself of every session id it runs under, the new one after `/clear` included. A clean deletes folder by folder within a 4-minute budget, and a failed one is not retried until the next session start. It deletes nothing while a running session's record or a transcripts folder cannot be read, or no running process has a record, and it never uses a temp root that is a link or, on Linux and macOS, that another user owns. It looks for the temp root where each system keeps it (`<temp>/claude` on Windows, `/tmp/claude-<uid>` on Linux and macOS). A row above the prompt shows once the temp space passes 20 GB (`warnGB`), with how much a cleanup would free now and a "clean now" button. `/bindwright:setup global` offers it, and it is recommended on.

### Changed

- **A PR closed without merging now loses its branch too (ci-watch 1.14.0, #1880).** GitHub deletes a branch by itself only when its PR merges, so every PR closed unmerged left its branch on the remote for good. The review rules for the 10th-red-round hard stop and for a PR dropped for good, and the ci-watch wake that asks for the hard stop, now say to close it with `gh pr close <n>` and then, when its branch lives in the repo rather than a fork, delete that branch on the remote only with `git push origin --delete <branch>`, which leaves the local branch and any unpushed work alone; the closed PR's Restore branch button brings the branch back. ci-watch's push check now reads `-d` and `--delete` and passes them to its dry run, so that delete goes on without new research while another watched PR is open, and a delete of an open watched PR's branch still counts as new work.

## [v8.12.1] — 2026-12-07

v8.12.1 stops two kinds of small pull request from waiting for five web lookups.

### Fixed

- **A plugin marketplace PR that only moves one plugin to its next release no longer waits for five web lookups.** Pinning a new release in a marketplace repo, such as the three-line change after each Bindwright release, carries no design of its own, yet opening it waited for the research. Now it opens without the lookups when the marketplace file is the only change, exactly one plugin entry moves its version, archive URL and SHA-256 to a later release of the same repo at its standard archive name, nothing else in the file changes, and the base branch requires a pull request (ci-watch 1.13.6, #1835).
- **A Bindwright update PR that also fixes the project's own docs no longer waits for five web lookups.** The update asks the session to correct docs that describe what the release changed, such as a script's behaviour or a workflow pin, before the first push, but any file the release did not write made the PR wait for research. Now a Markdown file edited in place rides along in the update PR without the lookups; a new, renamed or removed Markdown file, any other kind of file, and a PR that is not an update still wait (ci-watch 1.13.5, #1801).

## [v8.12.0] — 2026-12-07

v8.12.0 moves each pull request's changelog entry into a file under `changelog.d/` and fixes the release checks and the plugin directory listing.

### Changed

- **A pull request's changelog entry goes in a file of its own under `changelog.d/`, not under `[Unreleased]`.** Parallel pull requests and cascades no longer conflict in `CHANGELOG.md`. A release runs `python tools/changelog_compile.py vX.Y.Z <date>`, which folds every fragment and any entry left under `[Unreleased]` into the dated section, copying each entry exactly as written, and refuses an unknown heading without writing anything. The mod version check reads the new entries in `changelog.d/` as well.

### Fixed

- **A release of another repository cut with `gh release create --repo <owner/repo>` is no longer checked against this repository's version.** The version-check hook now leaves a `gh release create` to the repository its `-R` or `--repo` names, when that option comes before every other option and names a plain `owner/repo` that none of this repository's remotes points at, all of them github.com URLs. A command run by a wrapper such as `xargs`, a repository named with its host or built at run time, a remote off GitHub or rewritten by `insteadOf`, a project with no remote, and `gh pr create` keep the check.
- **Both READMEs name the lizard download.** Setup installs lizard 1.24.3 from PyPI when the code-size check needs it and it is missing, and the privacy lists now say so, with where it installs and how to skip it.
- **A late release run never puts an older plugin on the branch the plugin directory reviews.** The release workflow now leaves the `plugin` branch alone when it already holds a newer version than the release being built, so a run GitHub held in its queue, or an old release run again by hand, cannot replace the version under review. The release files and the marketplace pin go out as before.
- The setup skill no longer names the review token secrets beside the command that removes them, which the plugin directory's scan read as a credential sent over the network. The token script's `--help` now says how to list and remove an account token left from an earlier run.

## [v8.11.0] — 2026-12-07

v8.11.0 installs the helper only from `/bindwright:setup` and `/bindwright:update`, and leaves plugin auto-update off unless you say yes.

### Changed

- **Only `/bindwright:setup` and `/bindwright:update` install Bindwright's helper, and plugin auto-update is off unless you say yes.** The plugin directory refused v8.10.3, since its policy allows a download only as a one-time set-up step the user starts, with the version and checksum pinned, and no code that swaps itself in after review. Every other command that needs a missing or older helper, the doctor's fix included, now tells you to run setup or update instead of installing it. Setup asks about Claude Code's auto-update for the wrights marketplace on every run with no saved answer, with no as the default, and `/bindwright:update` asks a computer set up before setup asked it; a computer that already saved a yes, which earlier setups did without asking, keeps auto-update on until `/bindwright:setup global` asks again. The update notice stays on, so you still hear about new versions. Setup installs lefthook 2.3.2 (Homebrew gives the formula's current version) and pre-commit 4.7.0, the husky and simple-git-hooks commit checks activate with husky 9.1.7 and simple-git-hooks 2.14.0, and the README names each download and where it comes from.

## [v8.10.3] — 2026-12-07

v8.10.3 drops a file mention the plugin directory refuses.

### Fixed

- **The plugin no longer carries the file mention the plugin directory refuses.** The directory refused v8.10.2 for organizations that are not Verified, since `/bindwright:update` showed ``git show @{upstream}:./.bindwright/pristine.json``, and an `@` after a space is what Claude Code reads in a skill as a file to attach, here one in a dot folder. The skill now takes the upstream from the `# branch.upstream` line of `git status --porcelain=v2 --branch` and reads the same copy without an `@`, skipping it on a detached HEAD or a branch with no upstream as before. The directory check the packer runs on every pack now refuses an `@` file mention in a shipped skill, command or agent.

## [v8.10.2] — 2026-12-07

v8.10.2 gets the plugin passing the plugin directory's check again.

### Fixed

- **The plugin passes the plugin directory's check again.** The directory refused v8.10.1 for organizations that are not Verified, since the `paths:` example in `/bindwright:code-style` was one glob with a brace list of about 60 extensions, which the directory's validator does not expand and so could not check in full. The skill now names the extensions in plain text and has the session write one `"**/*.<ext>"` line per extension, so the profile it writes loads for the same files as before. The directory check the packer runs on every pack now refuses a shell brace list in any shipped text file, so the next one stops before a release instead of at the directory.

## [v8.10.1] — 2026-12-07

v8.10.1 stops a release cut in another repository from meeting this repository's version check.

### Fixed

- **A release cut in another repository from a session no longer meets this repository's version check.** The version-check hook read every `git tag`, `gh release create` and release PR against the session's own `VERSION` and changelog, so releasing another project from the same session, as after `cd <other repo> &&` or with `git -C <other repo>`, was refused for versions that repository never claimed. Now a Bash command whose text is nothing but `git` commands joined by `&&` or `;`, each with a `-C` that names an absolute folder of another git repository, runs unread. Its words must be plain printable ASCII, with no `$`, quoted `"` or `\`, wrapper, loop or other shell structure in them, since a variable such as `GIT_DIR` set on the way would point git back at this repository, and none may start another git or gh command, as `git -C <other repo> bisect run git tag ...` would. The folder must be one literal absolute path with no `.` or `..` part, with a drive on Windows, and in Git Bash a drive path (`/c/...`) is read as its drive. Any other spelling keeps the check, as do another worktree of the same repository and every PowerShell command, since the words PowerShell hands a native program can split differently from the ones it parsed. A `cd` is never read as a move, since a subshell, pipeline or function around it would change where it applies, so a release after `cd <other repo> &&` still meets this check: run it as `git -C <other repo>` instead. A `gh` command naming another repository with `-R` is still read here, tracked in #1836 (#1833).

## [v8.10.0] — 2026-12-07

v8.10.0 shows where a turn's end may compact the session, installs the helper only when you run a Bindwright command, and compacts a session that waits on CI.

### Changed

- **The state line now shows where a turn's end may compact the session.** The ctx bar in the facts line, which the state line at the end of each reply copies, draws the same tick the budgets row draws at the `tasks` mod's compaction line, so a phone that shows only the chat can see when the fill has passed it. The phone text (`/session-facts phone`) draws the tick too. The words "may compact at turn end" stay on the row and the phone text only, so the model reads a mark, not a warning (session-facts 1.8.0).
- **Bindwright's helper now installs only when you run a Bindwright command, never at session start.** When the plugin updated, `/start-session` used to download the helper the new plugin pins and install it without asking. Now session start only reports: it says once a day per repo that the helper is at another version than the plugin and that `/bindwright:update` installs it, as setup, the doctor's fix and the other `/bindwright:` commands that use the helper still do. The install itself is unchanged, pinned by version and checked against its SHA-256, and every setup or update run brings the hook copies setup installed to the shipped text, also on a current helper, so a refresh cut short finishes at the next run; it leaves any copy you edited and names it. The plugin directory accepts no plugin that downloads and swaps in code after its review, so this keeps Bindwright listable (#695).
- **The `tasks` mod now compacts between turns from 90% of the auto-compaction point, up from 85%.** The context every session loads at start already fills much of the window, so the old line compacted too often and spent more of each context than it saved. The turn that crosses the new line still has a tenth of the compaction point before Claude Code's own compaction. A `compactAtPercent` you set yourself stays as it is (tasks 1.13.0, #1822).

### Fixed

- **A session past the compaction line now compacts while it waits on a CI watch or background work.** With every task on hold or waiting on you, a turn that ended past the `tasks` mod's line skipped the compaction whenever something would wake the session later, so the turn that wake started began with the context nearly full and could run into Claude Code's own compaction mid-work. The idle gap is now used for the compaction, and the wake only holds back the prompt to carry on (tasks 1.13.0, #1822).
- **On a computer with Python and no Node, setup and `/bindwright:update` now bring the hook copies to the shipped text too.** The Python helper install left the hooks setup copied into `~/.claude/hooks` at their old text, so only Node computers got hook fixes. It now refreshes every copy you have not edited and names any you did, as the Node install does, also on a current helper, which it does not download again (#1827).

## [v8.9.0] — 2026-12-06

v8.9.0 tells a session when a newer Bindwright or FindWright is out and states the FindWright versions Bindwright works with.

### Added

- **A session that starts while a newer Bindwright or FindWright is out now says so.** A new hook, on by default wherever a plugin from the wrights marketplace is installed, compares each one with the version the marketplace pins and shows one line naming both versions and how to update, at most once a day per version, whether or not plugin auto-update is on. It asks the network at most once a day, in a background copy of itself, so a session start never waits on it, and stays quiet offline. `/bindwright:update` installs it on computers set up before it; `/bindwright:setup global` turns it off.
- **Bindwright now states the FindWright versions it works with, and `/bindwright:update` says when the installed FindWright is outside them.** The range starts at 2.7.0, up to below 3.0.0. After bringing both plugins current, the update names a FindWright that is older than the range, with how to update it, or newer than it, which means a newer Bindwright is likely out. `python tools/pack_plugin.py --findwright-check <version>` checks a version against the same range for the release flow.

### Fixed

- **The review gate's pattern scan no longer depends on two meanings of an empty value lining up.** When a PR changed the bind record's path, a line added before any file header would have been left out of the scan; git never writes one, so no PR was affected, and the scan now keeps such a line whichever paths changed (#1802).
- **The `/start-session` notice no longer announces a release users cannot install yet.** It read the newest version from the repo's `VERSION` file, which moves when the release is tagged, before the marketplace pins it; it now reads the marketplace pin. With the new update notice installed, it leaves new versions to that hook, so the same news never shows twice.
- **Two more pushes and PRs that change nothing new no longer wait for five web lookups.** A push with `--force-with-lease`, `--force` or `-f`, as after an amend or a rebase, was read as one that could change any open PR, even when it went to a branch with no PR; the check now gives git's dry run the same force option and compares what it would send, so only a push that changes an open PR's work waits. And a PR of files an update held back now opens without them when another branch that requires a pull request holds them back at that text, as when an update lands on `develop` and its workflow files go to `main` first (ci-watch 1.13.4, #1778).

## [v8.8.0] — 2026-12-06

v8.8.0 makes the tasks mod's compaction point a setting and shows it in the ctx row.

### Added

- **The tasks mod's compaction line is a setting, `compactAtPercent`, now 85% by default.** A turn that ends with the context at that share of the auto-compaction point or past it compacts the session between turns, where no turn's work is cut off, then the model is prompted to carry on. The line was a fixed 75%; across 58 sessions that compacted, turns ended early only from 90%, and one turn in twenty adds more than 13% of the point, so 85% lets most turns end before Claude Code's own compaction at the limit. Change it in `/task-list settings`, or `0` to turn it off (tasks 1.11.0, #1803).
- **The ctx row shows where the session compacts between turns.** While the tasks mod runs with keep-going, its line and auto-compact on, the bar turns yellow at its compaction line instead of a fixed 75%, a tick marks the cell that holds the line, and past it the row and the phone text add "may compact at turn end": from there a turn's end may compact the session, after the turn's work is done, instead of Claude Code compacting at the limit mid-turn. The tasks mod publishes its line for the row, and a change in `/task-list settings` shows when the next turn starts. The facts line the model reads keeps its figures only (session-facts 1.7.0, tasks 1.12.0, #1804).

### Fixed

- **Past the compaction line, background work no longer lets a turn stop with work left.** A running shell, subagent, monitor or CI watch counted as a coming wake, so a session at 97% with an open task and a shell polling CI stopped and sat full until the shell ended. Past the line, such a turn now ends, compacts and is prompted to carry on; a task that truly waits on that work goes on hold, and a wake the session scheduled itself (`/loop`, a cron) or a plan-limit pause still lets it stop (tasks 1.11.0, #1803).

## [v8.7.4] — 2026-12-04

v8.7.4 stops a look-alike file path from passing for the bind record.

### Fixed

- **A file at `b/.bindwright/pristine.json` no longer passes for the bind record.** On a runner whose git config turns diff prefixes off, that file's diff header is the same as the record's, so its added lines skipped the escalation pattern scan. Now, when a PR changes that path, the review gate scans every added line, the record's included (#1797).

## [v8.7.3] — 2026-12-04

v8.7.3 treats classic branch protection as requiring a pull request and keeps update PRs that only move the bind record out of deep review.

### Fixed

- **A branch under classic branch protection now counts as one that requires a pull request.** ci-watch read only rulesets for that, so in a repo whose base branch uses classic protection the later PRs of a Bindwright update, cascades and back-merges all waited for five web lookups, although nothing new was in them. Now, when no ruleset requires a pull request, classic protection counts if it requires one, holds admins to it too and names no one allowed to push past it. Reading it needs an admin token, which the repo owner's is; without one the check stays strict (ci-watch 1.13.3, #1791).
- **An update PR that only moves the bind record no longer escalates to a deep review on the record's stored text.** `.bindwright/pristine.json` holds the template text of every bound file, so a project whose `escalate.patterns` name words from its own rules sent every such PR to a deep review. The review gate's pattern scan now leaves the record's added lines out; `escalate.paths` can still name the file, and the routine review still reads it (#1793).

## [v8.7.2] — 2026-12-04

v8.7.2 reads `git -C <folder> push` like a push from that folder.

### Fixed

- **`git -C <folder> push` is now read like `cd <folder> && git push`.** The research gate counted any push written with `-C` as new work on every open PR, so pushing another repo's clone waited for five web lookups while a PR was open, although the same push after a `cd` went on. Now one `-C <absolute path>` between `git` and `push` names the push's folder, as git itself runs it: the session's own folder is dry-run and compared, and another clone is read by where its push addresses send. A relative path, a second `-C`, any other option before `push`, or a `cd` beside it keeps the strict reading (ci-watch 1.13.2, #1787).

## [v8.7.1] — 2026-12-04

v8.7.1 reads a push or `gh pr create` after a `cd` into the current folder like the same command without it.

### Fixed

- **A push or `gh pr create` written after `cd <the folder the shell is in> &&` is now read like the same command without the `cd`.** The research gate counted such a push as new work on every open PR without comparing it, so a tag push during a release (`cd <repo> && git push origin v8.7.0`) waited for five web lookups while the cascade PR was open, although a tag changes no PR's diff. The same `cd` kept a later PR of a Bindwright update or a cascade from its exemptions. Now a first `cd` to an absolute path that is the session's own folder moves nowhere, so the push is dry-run and compared, and a tag push goes on. On Windows a Git Bash drive path, either slash and the drive letter's case all match; the rest of the path must match exactly. A `cd` into any other folder, or one joined by `;`, keeps the strict reading (ci-watch 1.13.1, #1783).

## [v8.7.0] — 2026-12-04

v8.7.0 lets an update's later PRs skip the first round's research and brings a mod update to the sessions already running.

### Changed

- **An update's later PRs now open without the first round's research,** when the command names `--repo`, `--head` and `--base`, so a project no longer pays five web lookups two or three times for one update. Three PRs open this way. The PR that lands a file the update held back for later, such as the routine review workflow, opens when every file it changes is one the base's bind record holds back and its content is exactly the text the update wrote, so a later hand edit of that file still keeps the research. The helper pin's own PR opens when its only change is `.bindwright/helper.json` naming a published Bindwright release newer than the base's pin, with every download address and checksum matching that release's files and the checksums GitHub computes for them. And the update PR of a project without a helper pin opens when its bind record moves forward to a published release and it changes only files the record names, as the same PR already did in a project with a pin. Bindwright's own release PRs and a file a release adds keep the research for now (ci-watch 1.13.0, #1769).

### Fixed

- **A mod update now reaches the sessions already running,** even a session that watches only the entry modules a mod's `hooks/hooks.json` names, where an update that changed other files of the mod would wait for each session to restart. After such an update, `home.py update-mod` now flips the line endings of each entry module (LF to CRLF or back, or adds or drops a UTF-8 BOM on a file with no line break), which changes its bytes but not the code or the fingerprint the install record keeps, so the mod still reads as current and its next update still replaces the entry cleanly. An update also writes the entry modules last, so a session that reloads on the entry's change loads the other files already updated. The entry modules rewritten are the ones the installed `hooks.json` named before the update, the ones running sessions loaded. An update stopped before that rewrite leaves `.bindwright-reload.json` in the mod folder, so `mod-status` reads the mod as older and the next `update-mod` finishes the rewrite. An entry module that cannot be rewritten is named in the answer's `not_reloaded`, and the update still lands. Desktop sessions watch mod folders only with `CLAUDE_CODE_PLUGIN_DIR_WATCH` set, so without it they still take the update at the next session start (#1777).

## [v8.6.0] — 2026-12-04

v8.6.0 lets a PR of only Markdown, images and fonts open without the first round's research.

### Changed

- **A PR of only Markdown, images and fonts now opens without the first round's research,** when the command names `--repo`, `--head` and `--base`. The research gate refused a session hand-off PR because it had a commit of its own, so every session close needed five unrelated web lookups. A PR opens this way when every file it changes, both sides of a rename, is one the review gate passes without a review: the instruction files (`.claude/`, `CLAUDE.md`, `AGENTS.md`, `REVIEW.md`), the gate's scripts and guide, the review workflow and the project's own always-reviewed paths still keep the research, and so does a later push that changes such a PR's work. So does a base branch without the gate's own script and settings, and a file name with anything but letters, digits, `.`, `_`, `-` and `/`. The shipped `review-tiers.md` names the case beside the cascade (ci-watch 1.12.0, #1773).

## [v8.5.2] — 2026-12-03

v8.5.2 keeps Bindwright's own files out of a project's code count and checks the review guide's checklist only when the guide has one.

### Fixed

- **Setup and update no longer count Bindwright's own files as the project's code when they fit the code-size rule's file types,** so a project whose only shell files are the guard hooks' `run-hook.sh` and the review gate's setup scripts is no longer offered `.sh` for the rule (#1766).
- **The shipped `REVIEW.md` checks the review guide's checklist only when the guide has one,** so a project whose own guide has no checklist section no longer gets a deep review blocked on a section that is not there (#1767).

## [v8.5.1] — 2026-12-03

v8.5.1 makes the context fill in the State line match the budgets row at the end of the turn.

### Fixed

- **The context fill in a reply's State line now matches the budgets row at the end of the turn instead of the start.** During a turn session-facts handed Claude a newer facts line only once the last one was 10 minutes old, so a short turn with many tool calls wrote the fill from the start of the turn: one turn grew from 206k to 212k tokens and its State line read 56% while the row read 58%. A newer line now rides on the next tool result of the turn whenever the context text it shows has changed, at most once per batch of tool calls run together, and the 10-minute refresh still keeps the time current. The State line can still trail the row by what the turn's last tool result and the reply itself add (session-facts 1.6.1, #1760).

## [v8.5.0] — 2026-12-03

v8.5.0 has the two local reviewers hand off, with the points the routine reviewer could not settle going to the deep reviewer.

### Changed

- **The two local reviewers now hand off: the routine reviewer runs first, and the points it could not settle go to the deep reviewer as focus points.** This holds for a PR that edits the review workflow, where that includes what the routine reviewer would escalate, and for projects reviewed locally without CI, where the routine reviewer lists those points as questions apart from its findings and its verdict, so a question the routine review leaves open is settled by the deep review instead of being lost. The deep review still covers the whole diff.

## [v8.4.0] — 2026-12-03

v8.4.0 adds a REVIEW.md that gives a local `/code-review` and hosted Code Review the same bar as the CI review gate.

### Added

- **A `REVIEW.md` at the repo root gives a local `/code-review`, and Claude's hosted Code Review, the bar the CI review gate uses.** It tells a review to read `.github/review-guide.md` as the change's base branch holds it, as the gate does, check the change against the guide's project invariants and the checklist items whose trigger the diff matches, leave out style preferences, and report a gap the base branch already has as pre-existing. It lands with the review gate, so a project without it, or without GitHub Actions, gets none; a repo that already has a `REVIEW.md` gets the new text staged for merging, never written over it. The gate now always reviews a PR that changes a `REVIEW.md`, as it does `CLAUDE.md` and `AGENTS.md`, since the file steers every later review (#1750).

### Fixed

- **The routine review now reads a changed `REVIEW.md` in full instead of only scanning it as low-risk docs,** like `CLAUDE.md` and `AGENTS.md`, since the file steers every local and hosted review that follows it (#1752).

## [v8.3.0] — 2026-12-03

v8.3.0 tells Claude Code which mod tools only read, and stops ci-watch asking for research before pushes that bring no new work.

### Changed

- **compact-handoff's `recall` and the tasks mod's own `taskmod_list` and `taskmod_get` now tell Claude Code they only read,** so a call to one runs beside other read-only calls, such as a few `Read` calls in the same reply, instead of waiting for them. They register as read-only and safe to run side by side (`isReadOnly`, `isConcurrencySafe`, from Claude Code 2.1.334), as the built-in `TaskList` and `TaskGet` already are. The permission check is unchanged, since Claude Code still treats a mod's tool as one that writes (compact-handoff 1.1.0, tasks 1.10.0).

### Fixed

- **ci-watch's research gate no longer asks for new lookups before four kinds of push or PR that bring no new work.** A push written with its output filtered (`2>&1 | grep -v "^remote:" | head -3`), a closing `echo` or a comment was not read as a plain push, so it counted as new work for every open PR; now a pipe into `grep`, `head`, `tail` or `cat`, `2>&1`, an `echo` step and a comment are read through. A push from another repository's clone (`cd /abs/path && git push ...`) was charged to this repository's open PR; now that clone's push addresses, read from its config without contacting the remote, say where it goes, and it counts only when one may be a watched PR's repo. A merge of the base whose only conflict was the changelog counted as new work, since the PR's entry sat beside the base's new ones; now each file is compared on its own, and a file the base also changed may differ in its context lines as long as its changed lines match. And the rest of a Bindwright update after its helper pin was refused when it also fixed a project doc that names a workflow pin the update moves; now a file whose only change swaps a pin the PR's own workflow files swap passes, and a refusal names the files that kept the research (ci-watch 1.11.4).

## [v8.2.1] — 2026-12-03

v8.2.1 keeps usage-guard from losing a change to the shared pause and stops an old copy of ci-watch from taking a session back.

### Fixed

- **usage-guard no longer loses a change another session made to the shared pause at the same moment.** A session read the shared pause file, decided, and wrote the whole file back, so a pause another session had just extended to a later reset could be marked done or cancelled at its old reset, and a person's answer to a closed session's saved work or missed resume could wipe an answer or a new resume written in between. On Claude Code 2.1.334 or later every write of the pause file and the early-reset fence now lands only while the file still holds what was read, and is read and tried again otherwise; keeping or dropping saved work that changed meanwhile says so and changes nothing, and a resume set again meanwhile is no longer cleared (usage-guard 1.4.1).
- **A copy of ci-watch that a newer one replaced no longer takes the session back.** After a hot reload, a copy that read an older copy's name in the session's owner file wrote its own over it, and a newer copy's name written in between was lost, so two copies polled the same PRs until the newer one checked again. On Claude Code 2.1.334 or later the takeover now writes only while the file still holds the name it read, and a copy that misses reads the file again and stands down (ci-watch 1.11.3).

## [v8.2.0] — 2026-12-03

v8.2.0 stops a session from stopping near the compaction point because its context is full.

### Changed

- **A session no longer stops near the compaction point because its context is full.** Sessions that had finished every task on their list, or put the rest on hold, still ended turns at 90% or more of the compaction point with work left, in words such as "context is at 96%, so this is a good place to stop", which neither the keep-going prompt nor the check for a reply that stops on the compaction catches. Now a turn that ends at 75% or more of the point, with no task left that needs no one, nothing coming to wake the session and auto-compaction on, compacts the session whatever its reply says, and a prompt tells the session a full context is no reason to stop and to carry on the step it left open, or to say in one line what waits on a person (tasks 1.9.0).

## [v8.1.0] — 2026-12-03

v8.1.0 bases the prompt-cache countdown and idle compaction on the cache figures Claude Code reports.

### Changed

- **The prompt-cache countdown and idle compaction use the cache figures Claude Code reports.** From 2.1.334, Claude Code tells mods when the main conversation's prompt cache expires and how long it lives. session-facts now counts down to that expiry and times its idle compaction from it, instead of counting from the last reply on a lifetime read from the session transcript or guessed from earlier misses. So the countdown no longer says `cache lasts 5m` on a guess, and the lifetime is no longer read from the transcript after each reply. On an older Claude Code, and before a session's first reply, the old reading stays (session-facts 1.6.0).

### Fixed

- **A session start no longer shows a failed call when an optional file is missing.** `/start-session` reads the pending tracker writes, the hand-off file and the session steps when they exist. Sessions tended to chain those reads into one shell call, so a missing last file ended the call in an error and the whole call showed in red, though every read before it printed. The skill now says to list which of them exist first, with a listing that cannot fail, and read each one in its own call.

## [v8.0.1] — 2026-12-02

v8.0.1 names the default branch in the update's branch check as where a later workflow file lands.

### Fixed

- **The update's branch check names the default branch as where a later workflow file lands.** Under gitflow, `/bindwright:update` checks the branch against both `develop` and `main`, and gave as the reason that a workflow file it ships later lands on `main`. Its own later step sends that file to the default branch first, which in a project whose default is `develop` is `develop`, with no hotfix or cascade. The check itself was right either way; the reason now says the default branch, and the question it asks about a branch cut from `main` applies only where `main` is the default.

## [v8.0.0] — 2026-12-02

v8.0.0 skips the subscription reviews on pull requests from forks, and fixes cancelled reviews and ci-watch on a reused branch name.

### Breaking

- **The subscription reviews skip pull requests from forks.** The review action, now pinned to v1.0.292, skips a pull request whose branch lives in a fork, for every event that names it, comments included, unless the workflow sets `allow_fork_prs`, which the templates leave off: running on a fork's code with the repo's secrets is how a workflow gets taken over. So a deep review asked for on a fork's pull request gets no subscription review, on public repos too, since the deep review runs from comments, which carry the repo's secrets. The routine review on a public repo never had secrets for a fork's run, so nothing changes for it there; on a private repo that sends secrets to fork pull requests, its subscription runs now skip as well. Where a tier's run can read `ANTHROPIC_API_KEY` (the deep review always can, the routine review only where the repo sends secrets to forks), its first attempt still runs on the API credits and reviews the fork. A tier that ends with no verdict keeps `Review gate` red, and nothing overrides it. What to do: read the fork's change, then push its commits to a branch in the repo and open the pull request from there; on a private repo that sends secrets to forks, setting `ANTHROPIC_API_KEY` also works.

### Changed

- **Setup's record of the last render is marked as generated.** The `.gitattributes` setup writes now marks `.bindwright/pristine.json` with `linguist-generated=true`, so GitHub collapses it in pull request diffs and leaves it out of the repo's language stats, and code-search tools that skip generated files stop indexing it. Every update rewrites that file, so its diff was noise in every update's pull request, and its rendered copies of the rules could crowd a search for the rules themselves. The line ships where the `.gitattributes` does, with the guard hooks in the repo.

### Fixed

- **A cancelled review stops its session.** The review workflows pin the review action to v1.0.292, up from v1.0.286. When a review run was cancelled or timed out, the old version left the review session and its commands running; the new one stops them.

- **ci-watch no longer watches a closed PR that used the same branch name.** A push on a branch whose name an earlier, closed PR had used was watched under that closed PR, with its red-round count. ci-watch now watches a pushed branch's PR only while it is open (ci-watch 1.11.2).

## [v7.28.0] — 2026-12-02

v7.28.0 says in setup that the review API key pays first and what that can cost, and counts the context percentage to the compaction point.

### Changed

- **Setup says the review API key pays first, and what that can cost.** The setup question on how the reviews are paid for said that once the key's credits ran out the reviews would cost the plan's usage again, which reads as if the key were a bonus that runs dry. Credits bought in the Console keep the key paying for every review at API prices until they are spent, and with auto-reload on the key never runs dry, so the subscription never takes over. The question, the token script's `--api-key` option and the gate setup's secrets check now say that every review's first run goes to the key, before the subscription, while its organization has credit, and to set a monthly spend limit in the Claude Console first, on the organization or on a workspace of the key's own, since the default workspace cannot have one; the token script says it before it asks for the key. The reviews spend in the same order as before.

### Fixed

- **The context percentage counts to the compaction point, as its bar does.** The budgets row and the facts line filled the context bar against the point where the session compacts but printed the percentage against the whole window, so with a 500k window that compacts near 467k the two disagreed (at 250k the bar was half full and the text said 50% when the session was 54% of the way to its compaction) and the text topped out near 94%, never 100%. Read on the phone, where the bar has no color, a session at "84%" looked to have a sixth of its room left when it had about a tenth. Both now come from one figure, so 100% is where the session compacts; the full window stands in only when the compaction point is unknown. session-facts 1.5.3.

## [v7.27.0] — 2026-12-02

v7.27.0 makes a push of new work to an open PR wait for research, as opening it does.

### Changed

- **A push of new work to an open PR waits for research, as opening it does.** The ci-watch mod asked for five web lookups before a PR opened, then let every later push to it through until a review came back red, so a PR could open on research for one design and take commits of another; a PR that opened with no lookups, such as a cascade, could take commits of its own with none at all. A `git push` from the main session that changes the own work of an open PR it watches now waits for five lookups since the last PR opened or took new work, and a clean push spends them. git's own dry run of the push says which refs it sends and where, so a push of another branch goes on. The own work is the PR's diff from where it leaves its base branch, compared as git's patch ID between the head GitHub shows and the local ref the push sends, so merging the base in goes on without lookups; a push the check cannot compare, such as a force push or one on the PowerShell tool, counts as new work. ci-watch 1.11.0.

### Fixed

- **A push that only reindents a PR's own lines counts as new work.** git's patch ID drops all whitespace before hashing unless told otherwise, so ci-watch read a push whose only change to the PR's own lines was spacing, such as a reindent, as the same work and let it through without research. It now hashes the diff exactly as git prints it, whitespace kept (`git patch-id --verbatim`); merging the base in still goes on. ci-watch 1.11.1.

## [v7.26.4] — 2026-12-01

v7.26.4 fixes a split update's PR body path on Windows and stops an update on a branch whose bind record is older than the project's.

### Fixed

- **The rest of a split update opens with a Windows path to its PR body.** The ci-watch mod reads a `gh pr create` word by word to see whether it may open without new research, and it counted any backslash inside double quotes as a shell escape, so `--body-file "C:\Users\me\body.md"` fell outside what it reads and the PR waited for lookups it did not need. A backslash the shell keeps as it stands now reads as part of the word, and the refusal for a command that names its head but is not read as one plain step now says so. ci-watch 1.10.2.
- **An update stops on a branch whose bind record is older than the project's.** Under gitflow, `/bindwright:update` stopped only on a branch behind every base an update can land on, and a feature branch cut from `develop` usually holds all of `main`, so one far behind `develop` passed. It now compares the bind record's version on this branch with the record on each base and on its upstream, and stops when any of them is newer, naming the branch and both versions. When only `develop` is newer and this branch matches `main`, it asks whether this is the later PR that ships a workflow file from `main`, with "No, stop" first. Commit counts are shown as context and no longer decide.

## [v7.26.3] — 2026-12-01

v7.26.3 leaves alone a hand-off file the project's own session steps keep.

### Fixed

- **An update leaves alone a hand-off file the project's own session steps keep.** Under GitHub tracking, `/bindwright:update` said `/start-session` no longer reads a `*-CONTEXT_*.md` file at the repo root and offered to turn it into issues and delete it, though a project can keep one on purpose through `.bindwright/session-steps.md`. The offer now skips a file those steps name, by its name or a `-CONTEXT_` pattern that matches it.

## [v7.26.2] — 2026-12-01

v7.26.2 stops an update on a branch behind the branch its PR targets.

### Fixed

- **An update stops on a branch behind the branch its PR targets.** `/bindwright:update` compared the checked-out branch only with its own upstream, so a feature branch cut before the project was set up read as current, and the next check, finding no bind record there, said to run `/bindwright:setup` on a project that is already bound. It now also compares the branch with the remote copies of the branches an update can land on, the default branch and, under gitflow, both `develop` and `main`, and stops when it is behind all of them; when the record is missing here but one of them holds it, it says the branch predates the setup and to switch.

## [v7.26.1] — 2026-12-01

v7.26.1 stops an update on a branch behind its upstream and clears up a few split update and task list messages.

### Fixed

- **An update stops on a branch that is behind its upstream.** `/bindwright:update` read whatever bind record the checked-out branch held, so on a local branch one merge behind it started from an older version than the project had and the session committed onto the stale branch. It now fetches first and, when the branch is behind its upstream, says so and waits until it is brought up to date.
- **ci-watch's research refusal says an exempt opening stands alone.** A cascade or the rest of a split update opens without web lookups only when its `gh pr create` is the whole command, and a step before it, such as a `cd`, keeps the research. The refusal named the flags but not that, so a session read a `cd`-led refusal as the exemption failing. ci-watch 1.10.1 says it.
- **A split update says where its changes wait while the pin lands.** When an update lands `.bindwright/helper.json` in a PR of its own first, `/bindwright:update` now says to stash the rest of the update, leaving the pin out of the stash, before cutting the pin's branch, and to pop it on the update's branch once the pin has merged, which applies cleanly whether the pin was new or changed. Before, a session had to work out how to clear step 2's copy of the pin from its tree, and discarding it was refused as destructive.
- **A commit that failed no longer spends the task list's change.** The tasks mod holds a commit until the task list has changed since the last one, and it counted a commit as made whenever the shell call that ran it exited cleanly. A call that runs another command after the commit, such as `git commit ...; git log`, exits with that last command's status, so a commit refused by a hook or with nothing staged still spent the change and the retry was held for a list update that had already been made. tasks 1.8.1 keeps the change when the call was only plain git steps that move no HEAD besides the commit (`add`, `diff`, `log`, `mv`, `restore`, `rm`, `show`, `status`), finished in the foreground and left HEAD in the session's folder where it was; any other call, such as one with `git -C`, a `cd`, a `$`, a checkout or a background step, still counts the commit on a clean exit.

## [v7.26.0] — 2026-12-01

v7.26.0 opens the second PR of a split update without a second round of research.

### Changed

- **The second PR of a split update opens without a second round of research.** When an update moves `.bindwright/helper.json` in a project with the template check, the update lands the pin in a PR of its own and the rest after it, and ci-watch asked for five fresh web lookups before the second one though the first carried them. ci-watch 1.10.0 opens that PR without them when it is written `gh pr create --repo <owner/repo> --head <branch> --base <branch>` and GitHub shows the base requires a pull request and pins the version the head's bind record moves forward to, the head holds the base's tip, and every file the PR changes, both sides of a rename, is the bind record or one the base's record names. An update that adds a file keeps the research. The update skill now names that command for the second PR.

### Fixed

- **A reply kept through a compaction no longer shows its old State line as current.** A compaction keeps the last replies before it, and the chat shows them again after it, so the newest message read like a fresh status with figures from before the compaction, which a phone, drawing no budgets row, never corrects. session-facts 1.5.2 relabels a kept reply's closing `State:` line as `State before the <time> compaction:` and leaves the rest of the reply word for word.

## [v7.25.2] — 2026-12-01

v7.25.2 lists the project's docs that describe a script an update changed, with hidden folders shown.

### Fixed

- **An update lists the project's docs that describe a script it changed.** `/bindwright:update` searched the project's docs only for a workflow's old pins, jobs, steps and permissions, so a doc explaining how one of Bindwright's scripts works went stale unseen when the script's behaviour changed under the same names. For each script under `.github/scripts/` or `.github/review-checks/` the update changes, the skill now searches the project's docs for the script's file name and the name the release notes give it, and lists each hit beside what the releases changed in it.
- **The update skill lists staged copies so hidden folders show.** Most staged paths sit under `.claude/` or `.github/`, so a plain listing of `.bindwright/incoming/` looked empty; the skill now names a listing that shows them.

## [v7.25.1] — 2026-12-01

v7.25.1 fixes the cascade recipe and says how to put the helper pin on its own PR's branch.

### Fixed

- **The cascade recipe names the PR's repo and head.** `releases.md` opened the cascade PR with `gh pr create --base <dev> ...`, so gh took the head and repo from the clone's tracking or default-repo settings, and a session that followed the recipe never got ci-watch 1.9.0's exemption, which needs `--repo` and `--head` named in one plain command. The recipe now writes `gh pr create --repo <owner>/<repo> --head chore/cascade-<name> --base <dev> ...` and says to run it as a command of its own.
- **The update skill says how to put the helper pin on its own PR's branch.** When an update moves `.bindwright/helper.json` and the project has the template check, `/bindwright:update` asks for that file to land first in a PR of its own, but said nothing about how to get it onto that PR's branch, and the obvious route, restoring it from a stash, is one the tool-rules guard refuses. The skill now says to cut the branch from the PR's target and copy the plugin's `helper.json` over the file there again, as the update itself did.

## [v7.25.0] — 2026-12-01

v7.25.0 opens a cascade PR without the research round.

### Changed

- **A cascade PR opens without the research round (ci-watch 1.9.0).** ci-watch asked for five web lookups before every `gh pr create`, cascades included. It now lets a PR open without them when the command names it with `--repo` and `--head` and GitHub shows that branch brings nothing of its own: every commit is already on a branch of the repo whose rules require a pull request, and every merge is the one git makes by itself (git 2.45 or newer rebuilds it). The exemption covers the opening; commits pushed after it, as after any PR opens, are not checked (#1657). A repo whose rulesets require no pull request gets no exemption. A PR with any commit of its own, a hand-edited merge, a command that is more than one plain `gh pr create`, a head or repo flag in any other spelling (`--head=x`, `-H`, `-R`, a repeat), or anything GitHub or git cannot confirm still waits for the research, and `review-tiers.md` says the same.

## [v7.24.0] — 2026-12-01

v7.24.0 shows what an update changed in the files a project owns, lists the docs that still name a workflow's old parts, and fixes a long list of update, size check and review gate misses.

### Changed

- **`/bindwright:update` lists the project's docs that still name a workflow's old jobs, steps or permissions.** When an updated or merged workflow takes away a job, a job's or step's name or id, or a permission line, the skill searches the project's tracked files outside the workflows for each old one, as it already did for an action's old pin, so stale CI prose is fixed before the first push instead of in a review round.
- **An update shows what the template changed in a file the project owns.** For an `owned_changed` file `/bindwright:update` now diffs the template text the project last settled on, from the record the update replaced, against the new template text it staged, so the session sees the template's own change instead of a diff that is mostly the project's tuning. When that record no longer holds the old text (an update ran again first, or the file is new to the project), it says so and compares the staged copy with the project's directly, as before.
- **The guards' shared path helpers are marked as generated.** The five functions every guard carries to find the programs it runs (`real_path` through `trusted_folders`) now sit in one marked block in each guard, written from a single source in Bindwright's repo. An update shows the guards changed by that move and its three comment lines; what each guard does is the same.

### Fixed

- **A /clear while the fresh-session check runs no longer loses that level's card (session-facts 1.5.1).** The check reads the transcript at a turn's end, and a /clear landing while it ran held the card back but still recorded its level as shown, so the old session, resumed later, never showed it; landing the other way round, after the old session's end but before its id changed, the card could still reach the new session. The check now asks once whether the session it read is still the one on screen and has not ended, and uses that answer both to put the card up and to record it, so a held-back card stays due for the old session's next break.
- **The size check reads a file again when a slash or an apostrophe hid its brackets.** Its statement scanner reads a slash or an apostrophe in JSX text (`<p>Sign in / {cond && (`, `<p>Don't {count && (`), or a division at the start of a line, as the start of a regex literal or a string, so the brackets after it on that line went uncounted and the check gave up cutting the file into statements, which a TypeScript file needs when lizard loses its place in it. When a file's brackets do not add up, the scanner now reads it a second time opening only the strings and regex literals that close on their own line, as neither can span lines, and uses that reading when it adds up. A file the first reading cut keeps exactly that cut.
- **The review gate's setup reads the saved merge style and branching by their place in the answers.** `setup-review-gate.sh` took the first line of `.bindwright/project.json` that held `mergeStyle` or `branching`, at any depth, so a key of the same name elsewhere in the file would win, and a file saved on one line gave nothing and left the script on its defaults. It now parses the file and reads `advanced.mergeStyle` and `advanced.branching`, with Python 3.8 or later, or with Node when Python is missing, since setup runs on one of them. Both give the same result for every file short of nesting deeper than a parser supports, a limit the JSON standard leaves to each: a file or an `advanced` that is not an object gives no answer, and a file that is not valid JSON, bytes that are not UTF-8 included, stops the script with a plain message instead of carrying on with the defaults.
- **An update keeps a project's own skill-check steps and still brings the template's changes (skill-check 1.2.1).** `/bindwright:update` offered the template's start-session and close-session steps whole, so a project whose skills name their own hand-off file got steps that never matched its runs, and taking any other change to those steps meant declining and editing `~/.claude/skill-contracts.json` by hand. Each step in the template now carries an `id`, and a project's key keeps the template steps it last settled on under `_base` (a key from before falls back to the steps it turned down, its steps lined up by label). The update merges the new steps into the project's own by id, field by field: what the project changed stays while the template leaves it alone, the template's other changes arrive, a step the project added or removed stays so, and a field both changed is offered with the template's value and named. Keys that already match the template, ids and step order aside, are not asked again.
- **An update merges a file that ends without a final newline as cleanly as any other.** Git's line merge read a last line without a newline and the same line with one as two different lines, so in a repo file that ended without one, a template change near the end clashed instead of merging, the unchanged last line landed inside the staged conflict on every side, and settling it from the staged copy flipped the file's ending. The update now merges each version with a final newline and gives the result, a staged conflict included, the repo's own ending back.
- **The template check reads a PR's file list the way the workflows write it.** It split the list on every line separator Python knows, so a file name holding a form feed or a Unicode line break read as two paths, while both workflows write one name per newline; it now splits on newlines alone. Its own description and a comment no longer name the workflow steps as already present, since an update can land the check before the workflows that run it, and the gate's note on a failed workflows lookup now says the check carries the verdict where a step that continues on error leaves an older status.
- **The review docs name what a self-hosted runner needs and what a local review sees.** `review-gate.yml`'s runner note now lists the programs the review jobs call (bash, git, gh, python3, jq, curl, tar and sha256sum), which hosted Ubuntu runners carry, so a project on a self-hosted runner knows to install them: a runner without `jq` fails the gate with an error that does not name it. `review-workflow.md` now says the local routine review of a PR that edits the review workflow does not run the template check, which needs the merge commit GitHub builds for the PR, so findings in Bindwright's own template text count toward that verdict.
- **The template check lists Bindwright's text on PRs into a branch whose pin moved ahead of its record.** It rendered the release the PR head's bind record names, so a split update's PRs into `main`, which keep `main`'s older record while its helper pin moved on, listed nothing. It now renders the release the base's pin names, never older than the base's record, so the head picks neither the release nor the hash. The update skill also says the list counts only once the workflows that run the check have it: the routine review's on the base, the deep review's on the default branch.
- **The cascade recipe follows the template's own git rules.** `releases.md` titled the cascade `chore: cascade <name> into <dev branch>`, with no scope, on a `chore/cascade-<name>` branch that `git.md`'s Gitflow table did not list, so a review holding a project to its `git.md` blocked every cascade. The recipe now uses `chore(release): cascade <name> into <dev branch>`, and the table lists the cascade branch.
- **The live-check hook knows an update's workflow text on a branch cut before the update merged.** A split update's PRs into `main` keep `main`'s older bind record, so the hook read the new workflow lines as the project's own writes and asked for a `Live check:` line. Each update now also keeps the record it writes in git's folder (`bindwright-pristine-after.json`, beside the one it replaced), and the hook counts that record's lines as Bindwright's on every branch.

## [v7.23.0] — 2026-11-30

v7.23.0 suggests a fresh session when one runs long, reads every deep review through four lenses, compacts and carries on near the limit, and hardens the review jobs on self-hosted runners.

### Added

- **A long session suggests a fresh one (session-facts 1.4.0).** A session that runs for weeks keeps working on a summary of summaries, and Claude Code reads its whole transcript each time it opens, but nothing said when a fresh start would serve better. The budgets band now shows a blue card once per level crossed: at 10, 20, 40, 80 and 160 compactions, since what a summary drops grows with every round, and at a transcript of 250 MB, 500 MB, 1 GB and 2 GB, since opening one took over a second and half a gigabyte of memory at 250 MB and nearly 9 seconds and 2 GB at 1.3 GB. The card names the compactions, the days and the size, waits for a break in the work (no PR of the session still watched by ci-watch, and no task in progress, or one finished during the turn that is ending), and stays until dismissed, its record kept 90 days so a session resumed after weeks never shows it again. It never stops work and never closes the session. The transcript is read only as it grows, so even a 1.3 GB file is read in full once, in about a second.
- **The deep review reads every change through four lenses.** The review guide setup writes now has a "Deep review lenses" section that only the deep tier follows: every changed line inside the function or block around it, not the hunk alone; what the change removes or stops doing, and what relied on it; the callers of every function, signature, default or format it changes, found by searching the repo; and the project's rules in `CLAUDE.md` and `.claude/rules/`, checked against each changed file they cover. A project whose assistant files stay off git gets the first three, since a review in CI cannot read those rules. `/bindwright:update` merges the section into an existing guide.

### Changed

- **A turn that stops on the compaction compacts and carries on (tasks 1.8.0).** A reply that closes a turn by stopping on the compaction ("I'll pick this up after the compaction", "the context is almost full") is the sign the session should compact now, so the tasks mod lets that turn end without its refusal and compacts the session as it ends, once the context is at half the auto-compaction point or more, and then prompts it to carry on: with the task left to do, or, when every task waits on something and the compaction happened, with the step the turn left open. Only the reply's last two sentences count, each line of the reply its own sentence, and the stop has to fill a whole clause, so most reports of what happened around a compaction, and plans about compaction code, ask for nothing; a phrase check still misreads some sentences, and a misread costs one compaction. Under half the compaction point a compaction gains little, so nothing happens there, and the session compacts at most once while the task list stays the same, nothing compacts while auto-compaction is turned off, and nothing is prompted when a CI watch or other wake is coming.
- **An idle session near the compaction point compacts itself and carries on (tasks 1.7.0).** A turn that ended with a task left that needs no one, and nothing coming to wake the session, got a prompt to carry on, but near the compaction point sessions kept ending their turns there anyway, leaving the work idle until someone looked. When the context is at 75% or more of the auto-compaction point, the point where session-facts' row turns yellow, the session now compacts first, with the task to carry on named in the summary's instructions, and then gets the prompt in the fresh context. Two prompts that change nothing still end the asking, but a compaction starts the count again; it runs at most once while the list stays the same, and once it ends, everything the look checks is read again, so a prompt of the person's, a pause or a list change meanwhile stops the prompt. Nothing compacts while auto-compaction is turned off, and a compaction a hook vetoes or the engine refuses leaves the prompt as it was.
- **Every mod card sits under all the mod rows, on the left (usage-guard 1.4.0, shared-pc 1.2.0, session-facts 1.5.0).** usage-guard's cards (the pause, the arm question, the account switch, its notes and the offer to resume another session's work) and shared-pc's (a request, and the card saying turn-taking is off) were pinned to the band's right edge and drawn above or between the rows, so on a wide terminal they sat far from everything else, and each mod's cards landed at a different height. Every card now draws on the band's left edge, under every mod's row and right above the prompt, 30 to 64 columns wide as before, the way session-facts' fresh-session card does; cards from several mods stack. Each mod draws its own cards there, so none needs another installed. usage-guard's wake line and shared-pc's seat line stay in their own rows. On Claude Code before 2.1.330, the first release known to arrange the band this way, each card stays in its mod's own row, drawn once.

### Fixed

- **Every routine review job warns on a self-hosted runner.** Only the review job itself said that a self-hosted runner must be a fresh VM or container removed after each job, though Diff triage, Project triggers, Project pre-screen, Template check, Post review and Evaluate review outcome run on the same runner and each holds the run's GitHub token, Post review the review app's token too. Each now starts with the same warning, naming the job and what it holds, and runs it from the workspace folder, since two of those jobs work in a folder a later step makes. It still warns rather than fails, since GitHub reports only that a runner is self-hosted, not whether it starts fresh.
- **The Review gate no longer keeps a result the current run did not reach.** The gate writes its commit status only while both review workflows may set one on every branch that runs for the commit, so a status written while that held stayed in place once it stopped holding, beside a check that had moved on. Now, when that no longer holds, the gate still writes a status of its name that is already on the commit, found by reading every page of the commit's statuses. A job that may not read them leaves the status as it is without a word, and any other failed lookup warns once. Also, when the routine review cannot check out the gate's own files, it failed the gate check but left the facts the check carries as an earlier run wrote them, so a later deep review reading an old routine pass beside its own pass could write success over the failure. The step now records the routine error in those facts, unless a newer run already wrote them.
- **The template list survives any check folder name, and a check can no longer fill the runner's disk.** Template check unpacked the project's check folder next to its own working files, so a `prescreen.dir` named `out`, `pr.diff` or `files.txt` made a write fail and the list of Bindwright's template files was left out without a word, and the review then blocked on that text as the project's own. It now unpacks the folder apart, as Project pre-screen already did. Both pre-screen jobs also wrote a check's whole output to disk though they read only 4001 bytes of it; now only those bytes are kept, written as they are read, while the check runs to the end with its own exit status. A check that exits but leaves a process holding its output open now holds its job until the output reader's own time limit, where the job used to move on at once.
- **Every deep review job on the gate's runner warns on a self-hosted runner.** Only the deep review's model job said that a self-hosted runner must be a fresh VM or container removed after each job, though "Hold the Review gate for the deep review" and "Evaluate the deep verdict" run on the same runner and hold the run's GitHub token, which writes the Review gate. Each now starts with the same warning, naming the job and what it holds, run from the workspace folder.
- **A routine review that cannot check out the gate's files keeps the gate failed.** The step that records the routine error in the gate check's facts left a stored "skip" from an earlier run on the same commit in place, and any later deep pass then passed the gate whatever the error said. It also wrote once, so a deep verdict writing just after it could wipe the error. The step now marks the diff as reviewable beside the error, and reads the check back after 3 and 10 seconds, writing again while the error is gone, up to three writes, as the gate script does for its own writes.
- **A pre-screen check that ignores its time limit is stopped.** The check time limits in Project pre-screen (300 s) and Template check (240 s) only asked a check to stop, so one that ignored the request kept running, and Project pre-screen, with no time limit of its own, then held its runner for GitHub's six-hour default. Such a check is now killed 10 seconds after its limit, its output reader 10 seconds after that, and Project pre-screen stops after 60 minutes, room for ten checks at their full limit; past it the job fails, which fails the gate.
- **Nothing a deep reviewer starts can post the deep review.** The deep review's model job held `id-token: write`, so a process an attempt left running could mint the review app's token and post a second `## Deep review` comment, which the gate would read. That job's token now only reads, every attempt reads the PR with it, and a new job, "Post the deep review", alone mints the app's token: it gets the review as a file, never as text in its script, and posts nothing when a newer deep run already holds the gate, the PR head moved or the gate cannot be read. The verdict now reads only the comment carrying its own run's mark, so another run's review never stands in for it, however late it lands.
- **A missing gate checkout keeps the gate's status failed too.** When the routine review cannot check out the gate's own files, the step that fails the Review gate now sets the commit status again once it has confirmed its error still stands, since a deep verdict can set a passing status from facts it read earlier. It does so only when the commit already has that status and the error is this run's own. A rewrite that fails now names what failed instead of saying another workflow kept overwriting the facts.
- **A pre-screen check leaves nothing running, and Template check has a time limit.** A project check could start a child in a new session (`setsid`), outside the process group its time limit stops, and on a self-hosted runner without the runner's own cleanup that child could outlive the job. Each check now runs with an id of its own in its environment, and once the check ends every process still carrying that id is killed, the way the runner finds a job's processes. Template check also had no job time limit, so a stuck checkout could hold the runner for GitHub's six-hour default; it now fails after 30 minutes, which fails the gate as Project pre-screen does past its 60.
- **The deep review job drops a step that cleaned up nothing.** "Point origin back at GitHub" ran after the review attempts on the grounds that the review action leaves the job's token in the origin URL, but the pinned action does that only when no bots are allowed, and every attempt allows the routine review's bot, so it backs git with a credential helper and a URL with no token in it. The step is gone, and the comment above the job's checkout now says how the action handles the token.
- **The deep review posts exactly the review its check passed.** After the answer check accepted an attempt's review, two later steps read the review file from disk again before the post job got it, so a process a review attempt left running could rewrite it, turning a 🔴 into a 🟢, and the gate would read the rewritten verdict. Every attempt now runs with a marker every process it starts inherits, and each answer check first kills every process still carrying it, the way the runner finds a job's processes; the check then hands on a SHA-256 of the review it passed, and the post job posts nothing when the file no longer matches. The credits run's CLI also starts without the runner's command files, so nothing it starts can set its step's outputs. A process that clears its environment escapes the kill, as it escapes the runner's own cleanup, and the hash still refuses a rewrite of the file alone.
- **The deep review's answer check runs only from its own files.** The check's script and the gate reader it calls are written before the review attempts run, so a process an attempt left running could rewrite either before the check killed it, and the check would run the rewritten code. The job now takes each file's SHA-256 right after writing it, and every answer check compares both before it runs; when either changed, it names the file and does not run, so that attempt counts as returning no review.

## [v7.22.0] — 2026-11-30

v7.22.0 names one next wake per session, stops asking for a commit on a clean tree, and fixes a long run of review workflow, usage pause and ci-watch misses.

### Changed

- **A session names one next wake, in one place (usage-guard 1.3.0, session-facts 1.3.0).** usage-guard's slim line showed only an arm set by hand, while session-facts drew its own pause chip on the budgets row and a pause field on its line, so the two could name different times for the same session. usage-guard's slim line now shows the session's next wake, the arm set by hand or the pause's resume of its saved work, whichever comes first, in red when the usage limit set it and blue for an arm the person set, and publishes it for session-facts, whose line carries that one wake field (`armed: resumes <day time>`, with `with the pause` when the pause's reset resumes it); the pause chip and the phone text's pause line are gone, and the plan figures keep their reset time during a pause. Each wake still fires at its own time. An arm set by hand that comes due while a pause still holds moves onto the pause's wake as before, which the row names from the start, and now says so once, in the transcript and as a notification, where it used to move without a word while its row kept saying "at the time you set".
- **A `/close-session` on a clean tree no longer asks for a commit (skill-check 1.2.0).** The check counted the close's commit step done only when the run made a `git commit`, so a close whose work had all landed through pull requests merged before it, with nothing left to commit, still got a follow-up asking for one. A contract step can now carry `"orCleanTree": true`, which also counts it done when the project's git working tree is clean as the turn ends, read then with `git status --porcelain` in the project root and in the folder the shell is in, with untracked files and changed submodules counting as changes whatever the person's git config hides, and ignored files not. The close's commit step carries it. When the step is still owed, the follow-up says what the tree showed: changes left uncommitted, or a tree git could not read. Projects pick the new contract up at their next `/bindwright:update`.

### Fixed

- **A usage pause's compaction that the plan limit refuses runs at the wake instead (usage-guard 1.3.1).** Summarizing a large context costs plan usage too, and the share left above the wrap-up line is shared with every other session's wrap-up and with CI jobs already running, so the compaction could be refused for the very limit the pause was for ("You've hit your 5-hour limit"), and the session then resumed with its whole context on a cold cache. A compaction refused at the pause is now owed to the wake: once the session has resumed, it is tried once more at the first turn that ends, in the new window and on a warm cache, so every turn after it reads the summary. The resume itself goes on exactly as before, and one an account switch holds for a lift is waited for. That one try settles it, as does a context already under the compaction setting by then; it is dropped after a `/clear`, which already emptied that context, and when the resume was cancelled.
- **The routine review workflow's comments read as whole lines again.** Eleven comment paragraphs broke a sentence onto a short line; each is rewrapped with every word kept, and quoted names stay whole on one line. Nothing outside a comment changes.
- **The reviews say when they cut a check's output.** Both review tiers stopped the template-text list, and the routine review each project check's output, at 4000 bytes without a word, so a reviewer reading a shortened list treated the missing template files as the project's own and blocked on findings in them. The cut now lands on a whole character and ends with a `(cut at 4000 bytes)` marker right at the cut, so the reviewer knows the text is incomplete and a cut path never reads as the name of another file. No more than 4001 bytes of a check's output are read.
- **A project check can no longer forge the template-text list.** The routine review's pre-screen ran every project check in one job, writing into one folder, so a check that runs the PR's own code could rewrite the template check's list, and the review then let its own findings pass in any file the forged list named. The template check now runs in a job of its own, Template check, from the gate's commit and with none of the PR's code, and the review reads its list only from the report's first section; a list anywhere else counts for nothing. The new job, and the deep review's own step, also find the check when `prescreen.dir` is written with a trailing slash.
- **The ci-watch mod knows the Template check job (ci-watch 1.8.2).** It counts a round where only the review workflow's own jobs failed as a review round, and the new job was missing from that list, so a failed Template check counted as a code round.
- **Self-hosted review runners are told to start fresh for every job.** Picking the accounts before the first review keeps the tokens apart on a hosted runner, which starts clean for every job, but a reused self-hosted machine keeps the files and processes a review leaves behind for the next job, the steps that hold every account token included. The gate settings now say each review job on a self-hosted runner needs a fresh VM or container, removed after it, since registering the runner as ephemeral only unregisters it after one job. The local-runners skill sets up runners that take job after job on the same computer, so it no longer offers the AI reviews as work for them, and it leaves the two review workflows out of the jobs and runs it counts.
- **The template-text check lists only plain files.** It read each changed file's text with `git show`, which gives a symbolic link's target string as its text, so a PR that swapped a short template file for a link whose target string matched the render had the link listed as Bindwright's text, and the review let its findings pass. A path is now listed only when it is a regular file in the PR's commit.
- **An account probe leaves no process behind.** The reviews pick their account by sending each account's token a one-line request, and the timeout on that request stopped only the CLI itself, so a process the CLI started could live on with that token into the later steps, beside the reviews that read the PR. Each probe now runs in a process group of its own, and the whole group is ended once the probe answers or times out.
- **The live check no longer notes a workflow an update ships later.** When an update keeps the routine review workflow at its old base to ship it in a PR of its own, the bind's record holds the new text apart, under `held`, and the live check read only the old base, so that workflow PR got the "adds a write to an outside service" note though it matches the template. The held text now counts as Bindwright's too, while a write the project adds still gets the note.
- **The missing-files failure finds the gate on busy commits and says why.** When the routine review cannot check out the gate's own files, it fails the gate's status and check. Its status lookup read one page of 100 status contexts, so on a commit with more, an earlier green status could stay beside the failed check; it now reads every page. Its check lookup was tried once, so one failed call left the check in progress with no reason on it; it now gets three tries, like the status lookup.
- **A failed read of the review workflows no longer leaves an old gate status in place.** Before writing its commit status, the gate reads both review workflows to see whether they may set one, and any error there counted as "not yet", so the write was skipped without a word and an earlier status of the gate's name stayed beside the new check. A read that fails now gets two more tries; when it still fails, the gate writes its check and then fails the job, which says why. A workflow that is missing on a branch still counts as not ready.
- **The routine review's backup moves off an account the main review used up.** The backup's account is picked before the main review runs, so a plan that ran out during the main review left the backup on that account, where it failed and the gate failed closed until a re-run. When the main review ends on a usage limit that names no model family, on the account the backup was picked for, the backup now runs on the next account whose token is set. A limit on one model family keeps the account, since the backup runs another model.
- **A usage pause resumes a session that recorded work, even when its wrap-up stopped early.** At the wake, a session decided whether it had work only from the claim its wrap-up files. A wrap-up that stopped before filing it left a session with work saying "No saved work is on record" and sitting idle until someone came back. The resume now also counts the work its own pause arm recorded when the pause began, which survives a hot reload and a restart. A session that went on under a new id after a `/clear` carries that arm, so at the wake it resumes the earlier session's saved work by itself while that work is still on record and that session did not cancel its resume, and the card that offers another session's saved work no longer shows it. A session armed with no work still only waits.
- **The deep review's model job can no longer write the gate.** The job that runs the model held `checks: write` and `statuses: write`, and a process left running by one step can read the environment of a later step in the same job, so anything a review left behind could reach a token that sets what the merge counts. The hold before the review and the verdict after it now run in jobs of their own, "Hold the Review gate for the deep review" and "Evaluate the deep verdict", which check out none of the PR's code. The review job reads the PR's head again once it joins the review group, and the verdict is ordered by that moment, so the run that joined last outranks every run it cancelled.
- **The ci-watch mod knows the deep review's new jobs (ci-watch 1.8.3).** A failed or pending "Evaluate the deep verdict" or "Hold the Review gate for the deep review" read as some other check, so a deep run that errored before posting counted as a code round, and the wake for a deep run that never started did not come.
- **A red round's research hold no longer stops a commit on another PR's branch (ci-watch 1.8.4).** The hold lifts for a commit or push it can read in full and that cannot reach the red PR's branch, but a `git add` before the commit or a `git log` after it made the command unreadable, so a finished merge on an unrelated branch waited for the red PR's research. Staging and reading steps (`git add`, `status`, `log`, `diff` and `show`) now read as part of a plain commit, unless they carry `--output`, which can write any file.
- **A review on a self-hosted runner says the runner must start fresh.** Both AI review jobs hold every account token, and a reused self-hosted machine keeps what one job leaves for the next. Each now opens with a warning, shown on the run, whenever it runs on a self-hosted runner, pointing at the `runner` setting in `.github/review-gate.yml`. It warns rather than fails, since GitHub reports nothing that tells a fresh runner from a reused one.
- **The tasks mod no longer asks for a task update twice for one commit (tasks 1.6.1).** A commit waits until the task list changed since the last commit, and `git commit --amend`, which replaces that commit, waited too, so fixing a commit message a hook flagged right after it landed took a second, empty change to the list. An amend of a commit made in the same session now needs no new change; the first commit of a session, an amend included, still waits for one, and the checks for two tasks in progress and for old holds still apply to every amend.
- **A re-run clears the missing-files failure again.** When the routine review cannot check out the gate's own files and its status lookup gets no answer, it no longer sets a failure status of the gate's name: on a branch where the gate script writes no status, nothing short of a new push could clear one. It still fails the Review gate check, still fails a status of the gate's name it finds, and now says on the run when it could not read the statuses.
- **A usage pause's wrap-up finishes on any plan (usage-guard 1.2.4, shared-pc 1.1.1).** The wrap-up asked the model to run the close-session skill, which needs many turns, so on a plan with little left the usage ran out before it finished and the session's work was never saved. The wrap-up now runs as code: it files the work record, stops each project's background work and compacts the session by itself when its compaction setting and the time to the wake call for it, and asks the model only to stop the background tasks it started and write a one-line note of what it was doing and its next step, kept on the pause's own resume apart from any arm the person set. Every resume of that work hands the note back, beside the reason of an arm the person set for the same reset, after an account switch, and when another session takes the work over or the session is opened again; when no note was written, saved work resumed that way is told so, and the resume still goes on from the conversation, the task list and git. A note written after a `/clear` still reaches a session that takes the work over, and one written after the resume was cancelled, for this session or for all of them, or after the pause ended, is not kept. shared-pc's refusal of heavy work during a pause now points at the wrap-up's note instead of a commit and a hand-off.
- **A pause still compacts when another prompt starts a turn right after its wrap-up (usage-guard 1.2.5).** The compaction a wrap-up owes ran one second after the wrap-up's turn ended, and when another plugin's prompt started a turn inside that second, Claude Code refused it, since it does not compact while a turn runs, and nothing asked again: the session waited out the pause with its full context. A compaction refused because a turn is running now stays owed and runs once that turn ends, and the same holds for one asked for with the arm tool's compact option or with `/usage-guard arm ... compact`.
- **The tracker rule covers a board whose Status options are its own.** It said the board's Status field follows the issue's status, which holds only where the board has an option of the same name, so on a board with options such as Dropped an item that will not be done closed but stayed in the board's queue. Where no option matches, the rule now has the session set the board's option that means the same too, and names the command that does it.
- **An update names the live check's pointer when a project's own testing rule lacks that section.** The live-check hook's note points at `testing.md` § Test the real code, but it was written without the backticks the update reads a pointer by, so a project whose own `testing.md` has no such heading heard nothing. The pointer is now written that way, and a test fails any template that ships a bare one.
- **The review rule warns against closing and reopening a PR again.** The warning went out with the fix that lets the gate write a commit status, but whether a gate run writes one depends on the workflows and gate script on several branches, which under gitflow reach them at different times, so reopening can still leave `Review gate` stuck. The rule now says never to close and reopen a PR to run its review again, and to push a commit instead, which starts a fresh review on every version of the gate.

## [v7.21.7] — 2026-11-27

v7.21.7 fixes review gate statuses that nothing cleared and picks the review accounts before any review runs.

### Fixed

- **A missing gate file no longer leaves a failure status nothing clears.** When the routine review cannot check out the gate's own files, it set a failed Review gate status on any failed lookup, even in a repo whose gate never writes statuses, so a re-run stayed blocked until the next push. It now tries the lookup three times and skips the status only when the commit has none; a lookup that never answers still fails closed.
- **The gate's commit status waits for the PR's own base branch.** The gate began writing its status once the default branch's review workflows allowed it, but a PR into another branch runs that branch's copy of the routine review, so until the release reached it there the routine tier was refused while the deep tier wrote, and the status lagged the check. The gate now also reads the workflows on the base of each open PR whose head is the commit.
- **The attribution guard says why it refuses a body file the command writes itself.** It reads a `--body-file` or `-F` file before the command runs, so a command that writes the file and passes it in one go was refused with "could not read message/body file", which read like a wrong path only. It now says the file was not found where the guard reads it, and gives both fixes: write it in an earlier call, or use a literal absolute path.
- **The live check no longer notes Bindwright's own scripts.** An update PR carries the writes in Bindwright's template scripts, such as the review gate's, so every update got the note though the project added no write. A line the bind's record holds as Bindwright's text for that file is now left out, while a write the project adds to one of those files still gets the note.
- **The reviews pick their accounts before any review runs.** With several account tokens set, the routine and deep reviews picked the account for each attempt in a step that holds every token at once, and those steps ran after an AI review had already run on the same runner, so anything that review left behind ran next to all the tokens. Both picks, and the stable CLI copy the backup is probed with, now run before the first review. A backup's account is now picked before the main review spends anything, so an account that review uses up while it runs keeps the backup on it, which fails closed until a re-run.

## [v7.21.6] — 2026-11-27

v7.21.6 lets an update's early PR move to a newer release cleanly and stops the live-check hook on time when gh hangs.

### Fixed

- **An update's early PR moves to a newer release without a clash.** When an update lands in two PRs, the early one (the workflow edit into the default branch) keeps that branch's record of the files, so running the update again on it after a newer release read the files it already carried as the project's own edits and reported them as conflicts. `/bindwright:update` now says to put those files back to the base branch's copies first, so the second run updates them cleanly.
- **The live-check hook stops on time when `gh` hangs.** When its call to `gh` ran out of time, the hook waited for `gh`'s output again, and on Windows a program `gh` started kept that output open, so the hook could run past its time and be cut off before it wrote its note. It now stops `gh` and goes on at once, as the tool-rules guard already does.

## [v7.21.5] — 2026-11-27

v7.21.5 makes the deep review workflow's comments stand on their own.

### Fixed

- **The deep review workflow's comments stand on their own.** Its comments sent the reader to the routine review workflow for the account ceiling variable and for how the review's account is picked, but an update lands the deep review workflow before the routine one, so for a while they pointed at text the repo did not have yet. They now describe the extra account tokens, the ceiling variable and the account pick themselves, with no pointer into the other workflow.

## [v7.21.4] — 2026-11-27

v7.21.4 gives the deep review the list of Bindwright template files a PR changes.

### Fixed

- **The deep review gets the list of Bindwright template files a PR changes.** Only the routine review read the pre-screen's template check, so the deep review blocked on findings in Bindwright's own template text that the routine review sends upstream. The deep review now runs the same check from the base branch on GitHub's merge commit for the PR, reads its list in its brief, and files findings in those files under "Upstream: Bindwright template text" instead of the verdict.

## [v7.21.3] — 2026-11-27

v7.21.3 has every guard trust the same PATH folders, taken from the folder the session runs in.

### Fixed

- **Every guard trusts the same PATH folders, taken from the folder the session runs in.** With a repo at the home folder and a session folder below it that is no repo, the tool-rules guard and the version check trusted a program in a subfolder of the session folder that the attribution guard skipped, and the live-check hook ran the first `gh` on PATH. All of them now find every program through one shared rule given the session folder, and a test keeps that rule the same in each copy.


## [v7.21.2] — 2026-11-27

v7.21.2 makes the guards skip a program inside a session folder that is not a repo, and fixes a size check misread.

### Fixed

- **Every guard skips a program found inside a session folder that is not a repo.** The release and attribution guards still ran a `git` or `node` from a folder inside such a session folder, which the tool-rules guard already skipped. All four guards now share one rule for which folder a repo could ship programs in, and a test keeps that rule the same in each copy.
- **The size check measures a function with a bracket in a regex right.** lizard read a bracket inside a regex literal, such as `/[*?[{]/`, as code, and folded that function into the ones after it, so a three-line function could read as a hard breach of hundreds of lines. When lizard reports a JavaScript function that reaches the first line of a later top-level statement, the file is now read again one statement at a time, as TypeScript already is, so a misread stays inside its statement. An arrow function written without a semicolon, which lizard ends on the next statement's first line, is read that way too and gets its own lines; every other file is read exactly as before. TypeScript functions whose opening brace sits on its own line, with or without a comment line before it, are no longer cut from their signature, which made them read as one line long.

## [v7.21.1] — 2026-11-26

v7.21.1 finds git and gh again in a session started at the home folder and stops a global hook install from refusing every command.

### Fixed

- **The tool-rules guard finds git and gh again in a session started at the home folder.** Its search for the repo a program could come from took the session folder itself as that repo, the home folder included, so with a dotfiles repo at home it skipped every program folder under home (`~/.local/bin`, nvm, a Homebrew in home) and its commit checks found no git. A home folder now never counts, as the other guards already read it.
- **Installing a global hook can no longer leave every shell command refused.** `home.py install-hook` took any `--python` value, so a run that passed `find-python`'s whole JSON line wrote it as the hook's command, and a guard set to block on failure then refused every Bash and PowerShell call on the computer. It now refuses a `--python` that names no file, and setup and update say to pass only the path in that line's `python` field.

## [v7.21.0] — 2026-11-26

v7.21.0 stops telling a session to stop or hand off near the compaction, and wakes a session whose CI wake never comes.

### Changed

- **Nothing tells a session to stop, hand off or change course near the compaction any more.** The turn's end is refused once whenever a task needs no one and nothing will wake the session, whatever the context fill; before, that held only past 75% of the compaction point, and below it a turn could end on a task left open. The tasks mod's near-compaction prompt, the session-facts (1.2.0) line's note about the coming compaction, and `token-efficiency.md`'s advice to keep the task list current as the context fills are gone, and `/close-session`'s description no longer mentions the context. The line still shows how much room is left before the compaction.

### Fixed

- **A session no longer sits idle when the CI wake it waits on never comes.** The tasks mod held its keep-going prompt back while ci-watch's file still listed an unsettled watch, so a watch whose poller had stopped kept a session idle for hours with work left. ci-watch (1.8.1) now stamps each watch with the time of its last poll and its poll interval, and the tasks mod (1.6.0) counts a watch as a coming wake only while it was polled in the last 10 minutes (three intervals when ci-watch polls slower), or, for a watch saved before the stamp, started within 65 minutes. A watch that reads silent is first only suspected, since the computer may have slept or the session just resumed before ci-watch polled again: it counts as gone once the same silence outlasts a 5-minute look. While a CI wake is still coming, the idle session looks again every 5 minutes; any new turn cancels that look, also one a reloaded copy of the mod sees, and a plan-limit pause never starts one.

## [v7.20.0] — 2026-11-26

v7.20.0 gives each mod its own version, makes test fakes refuse what the real service refuses, puts research before every review round, and uses GitHub's issue statuses.

### Added

- **Fakes of outside services refuse what the service refuses.** `testing.md` § Test the real code gains the rule, along with one real call for each new kind of write to an outside service, and the review guide's checklist gains the matching row. A new project hook, `live-check.py`, reads each pull request right after `gh pr create` or `gh pr edit` opens or changes it, and notes one whose diff adds such a write with no `Live check:` line in the body; it only logs for now, and never blocks.
- **`/bindwright:update` lists the Bindwright files the new template text points at that the repo does not have.** The update's output gains a `missing` list, one entry per written file, so a rule that now names a file the project left out is named before it reaches a review. The same list names a section the new text points into that the repo's copy lacks, an `unlinked` list names each new file whose pointer from an owned or unsettled file never landed, and a `stale` list names each kept file that still points at something the update removed.
- **The tasks mod holds a commit while the task list says something that may no longer be true.** Besides waiting for the list to change since the last commit, a commit now waits while more than one task is in progress, and while a hold has gone more than 6 hours without being set again, listing each one to fix. Setting a hold again is how a session confirms it still holds, so a hold whose wait ended (an answer the user gave, a count that passed) no longer sits unchecked. `task-tracking.md` says so.
- **The routine review skips an account past a usage ceiling, not only a spent one.** With more than one account token set, the review now sends each account a one-line request first and runs on the first one whose plan use is under the repo variable `REVIEW_ACCOUNT_CEILING` (a whole percent, such as 98), so it no longer spends the share of a plan that a local usage guard keeps back for its sessions. When every account is past the ceiling, the one with the most room left runs the review; without the variable only a spent plan moves it on, as before, and with a single token nothing is sent. `set-review-tokens.sh` writes the variable into every repository it sweeps, from `--ceiling` or else the percent the usage guard pauses at, and `--ceiling` alone writes only the variable, so a changed pause percent reaches the reviews in one run with no token asked again; the usage guard's pause setting says so. The backup attempt picks its account the same way, and so do the deep review's first attempt, its retry and its fallback; the picker, `.github/scripts/pick_account.py`, ships with the other gate scripts, and each workflow reads it from the PR's base or, when the base predates it, from the default branch.
- **Each mod carries its own version.** Every mod's manifest said 0.1.0 since it first shipped. Each now names a version worked out from its history: 1.0.0 in the release that first shipped it (2.0.0), then one minor for each later release that added to it and one patch for each that only fixed or reworked it. That gives ci-watch 1.8.0, compact-handoff 1.0.3, mods 1.1.0, runners 1.3.2, session-facts 1.1.0, session-info 1.0.1, shared-pc 1.1.0, skill-check 1.1.1, tasks 1.5.0 and usage-guard 1.2.2. From here on a mod's version moves in the same change as its code, and a check fails a change that forgets. `/bindwright:update` names the installed version and the new one for each mod it offers to update.
- **The tracker rule uses GitHub's issue statuses where the repo has them.** GitHub issues can now say Backlog, Todo, In progress, In review, Done, Not planned or Duplicate, in preview and reaching repos one at a time. `tracker.md` gains § Issue status: a session sets an issue to In progress when work on it starts, leaves Todo to GitHub, leaves In review and Done to GitHub for PRs into the default branch and sets them itself when the PR that resolves the issue goes into any other branch, where GitHub links nothing, and closes an item that will not be done as Not planned or Duplicate through its status. It holds the two commands that list a repo's statuses and set one. A project board's Status field follows the issue's status both ways, so the session sets the issue, not the board. A repo without the statuses skips the section.

### Changed

- **The commit subject and PR title limits are checked after the command, from what landed.** The tool-rules guard no longer splits a command into words to find its `-m` or `--title`, which left every PowerShell call, here-document and message file unread. After any Bash or PowerShell call that mentions `git commit` or `gh pr create` or `edit`, it now reads the subject with `git log -1` and the title with `gh pr view`, and tells the session when a subject runs over 72 characters, or a title over 64 where PRs squash-merge. Over two days of side-by-side use it caught 7 long subjects and 10 long titles where the old rows caught 2 and none, at a median 45 ms per commit. Setup registers the guard for the after-command event too, `/bindwright:update` adds that registration to a home copy installed before it, and `home.py install-hook` takes `--matcher` with `--events` for that.
- **Research comes before every round of review, the first one included.** `review-tiers.md` and `local-review.md` now ask for five compared lookups before a PR opens and before the fix of every red round, in place of a step back after the 3rd, the 5th and every red round from the 6th. The ci-watch mod holds `gh pr create` until five distinct lookups have run since the session last opened a PR, and every red round now holds edits, commits and pushes until five more have run. The 10th red round in a row is still the hard stop.

### Fixed

- **`/bindwright:update` lands the account picker on the default branch no later than the workflows that read it.** Workflow edits reach the default branch first, and the review workflows read `.github/scripts/pick_account.py` from the PR's base or, failing that, the default branch, so a workflow that arrived first would run without the picker until the next release and keep a spent account. The update now ships the script with the `claude.yml` edit, or in a PR of its own before the first workflow PR.
- **The usage-guard card's buttons wrap to a new line when the card is narrow.** With a pause armed, the card shows Dismiss and both Cancel resume buttons in one row, and on a narrow window the last one ran off the card's edge, cut mid-word. The row now wraps, so each button stays whole.
- **A second review run on the same commit no longer leaves the merge blocked.** Closing and reopening a PR, or opening a new PR on a commit that was already reviewed, could file the `Review gate` check under a check suite the merge no longer counts, so the merge reported the check as expected although it had passed. The gate script now also sets a commit status named `Review gate` to the same result on every write, and the newest status for a name always counts, while a failing check of that name still blocks. The review workflows grant `statuses: write` to the jobs that run the script; the script sets the status only once both review workflows on the default branch grant it, since a job without the permission could not replace a status another job set. Until then the check alone carries the result, as before, so an update's PRs can merge in any order. `review-tiers.md` drops its rule against closing and reopening a PR. A status belongs to the commit, as every commit-level check on GitHub does, so a new PR on an already-reviewed commit counts that review until its own run sets the status to pending a few seconds after it opens; its other required checks start again at the same time. A status GitHub refuses is sent again without its description, which GitHub takes; when that is refused too, as under a rate limit, the check is still written with the verdict and the step fails, so re-running the job sets the status again.

## [v7.19.1] — 2026-11-25

v7.19.1 fixes the review gate's setup and `/bindwright:update` around default branches and the helper pin.

### Fixed

- **The review gate's setup checks `main` too when `develop` is the default branch.** With no `--branch` names it took only the default branch then, so the session start's plain `--check` never looked at `main`'s ruleset or merge methods. It now adds `main` when it exists, the way it adds `develop` when `main` is the default.
- **`/bindwright:update` notices a saved default branch GitHub no longer uses.** A gitflow project that changed its GitHub default branch after setup kept the old answer, so every update wrote the wrong branch into its rules (where workflow changes land, which branch the first setup PR targets) and clashed with the project's own fixes. The update now compares the saved answer with GitHub's default branch before it runs and offers to save the one GitHub uses.
- **`/bindwright:update` says to land the helper pin in its own PR first.** The review's check that sends findings in Bindwright's own text upstream trusts only the pin on the PR's base, so on an update PR it recognised none of the new release's files, and a finding in one of them blocked the project's merge. The update now says to merge `.bindwright/helper.json` first, then the rest.

## [v7.19.0] — 2026-11-25

v7.19.0 gives each branch the merge methods its PRs need and offers the code types the size rule misses.

### Fixed

- **The review gate's setup gives each branch the merge methods its PRs need, from the saved merge style.** The setup script ignored the style saved at setup unless it was passed by hand, and it allowed only that one style on every branch and in the repository's settings. A project that squash- or rebase-merges its work PRs could then not merge its release, hotfix or cascade PRs, which need merge commits. The script now reads the saved style and branch model, and under gitflow it allows merge commits alone on main and merge commits beside the style on develop, while a trunk project's main takes the style alone; a ruleset that covers several branches takes all their methods combined, since one rule cannot tell them apart; the repository's settings allow every method a branch needs, since they switch a method on for all branches and each branch's ruleset narrows it. Its check also reports, and a run without `--check` repairs, a ruleset whose pull request rule allows other methods, since GitHub merges only with a method every rule on the branch allows. The git rules now name hotfix PRs among the PRs that always merge with a merge commit.

### Changed

- **`/bindwright:update` offers the code types the size rule misses.** A project set up from the size rule's own shorter file list could leave out Vue, Svelte, `.mts`, MQL5, shell and other code it tracks, so the rule never loaded for those files and an update never revisited the list. The update now compares the rule's list with the code types the repo tracks, offers to add the missing ones, and, when the size check is there, says how many new breaches they bring and offers to record them in the baseline or fix them first, so the next PR does not fail on files it did not touch.

## [v7.18.0] — 2026-11-25

v7.18.0 loads less text at session start, adds tool-rules notes for risky git habits, warns when scratch folders grow huge, and offers to clean up leftover browser profiles.

### Added

- **The tool-rules guard notes a branch switch chained with other commands.** `git checkout <branch> && ...` or `git switch <branch>; ...` is logged in observe mode, since a refused or failed chain can skip the switch and leave the next edit on the wrong branch. A `git checkout -- <file>` restore is not a switch and is left alone.
- **The tool-rules guard notes a merge in another style than the repo's.** A `gh pr merge --squash` or `--rebase` (or `-s`, `-r`) in a repo whose saved merge style is another one is logged in observe mode, since mixing styles breaks the history the repo reads: squashing a release PR, for one, makes `main` and `develop` diverge. `--merge` is never logged, since gitflow merges release and cascade PRs with it whatever style the work PRs use.
- **The tool-rules guard notes a commit that edits a released changelog section.** A `git commit` run while the staged `CHANGELOG.md` changes or drops a section whose heading carries a date, against the last commit's copy, is logged in observe mode, since a released section records what that release shipped and new notes belong under `[Unreleased]`. A line added at the end of a released section counts too, while a new release section cut from `[Unreleased]` does not. The guard reads both copies as git stores them and never opens the file on disk, so an edit staged in the same command as the commit is not seen.
- **The tool-rules guard watches for over-long commit subjects and PR titles.** A `git commit -m` whose first line runs past 72 characters, and a `gh pr create` or `gh pr edit` title past 64 in a project whose PRs squash-merge, are now logged before the command runs, so a review round is not spent on them later. The rows start in observe mode, as every new row does: they log what they would refuse, which `/bindwright:doctor` reports, and refuse nothing until a later release. Only a plain Bash command is read, split into its words as Bash splits it: a PowerShell command, one holding `$`, a backtick or a backslash, and a message read from a file are left alone.
- **The reply style keeps a hit rate, and restates its whole text only while a session falls short.** Under Straight Talk, each session now keeps a record of how many of its replies broke none of the rules a pattern can check, counts only and never a reply's words. While that share is at or above the goal, 90% unless `~/.bindwright/reply-style/config.json` sets `goal`, the reminder before each prompt is a one-line pointer to the style instead of its text of about 3k characters; below it, the whole text comes back with the session's rate. A new session goes by the last session's record until it has five replies of its own, unless one of its own replies has slipped already. `/close-session` reports the rate against the goal, and when the last three sessions all fell short it names the rule they broke most and proposes a change to the style's text, made only on a yes.
- **The ci-watch row names the PR's review round.** The line above the prompt now reads `⏳ PR 14 · round 3 · 2/4 done`, so it shows how many rounds the PR has taken without asking `/ci-watch rounds`. A round is one pushed head whose checks settled, counted the same way as the step backs and the hard stop, so a head the count never records (someone else's push, a conflict with the base, a timeout) shows no number. `/ci-watch` and its phone text carry it too.
- **Bindwright warns when Claude Code's session scratch folders grow huge.** A scratch script that starts a headless browser with its own profile folder, and never deletes it, can fill a drive one run at a time: one ended session here left over 110 GB of browser profiles behind. `/start-session` now measures the session scratch folders in Claude Code's temp folder once a day, in the background so the start never waits, and its notice says so when they pass 5 GB; `/bindwright:doctor` names the biggest folders with their sizes. Both read sizes only and delete nothing.
- **A session start offers to clean up the browser profiles earlier sessions left behind.** A new computer choice, the browser leftovers check (recommended; the next `/bindwright:setup` asks it once on a computer set up before), looks in Claude Code's temp folder once a day, when a new session starts, for browser profile folders no browser uses any more. When it finds any, the assistant says how many, about how much space they hold and which projects' sessions made them, and offers the cleanup: on a yes it deletes the folders. A folder is offered only when nothing inside it changed for three days and no browser holds its profile lock, the age rule the system temp cleaners use, and the starting session's own is never offered. The size warning above catches any leak once it passes 5 GB; this one names the browser profiles at any size and can remove them.
- **Every project's rules ask a browser script to clean up after itself.** The token-efficiency rule now says that a script starting a browser with its own profile folder stops the browser and deletes the folder on every exit path, and that its next run clears what a killed run left.

### Changed

- **Less text loads at session start.** The global instructions drop "Auto memory", which repeated Claude Code's own memory instructions, and "Time-of-day awareness", which explained a `[time]` hook the session-facts mod replaced; the code-research section becomes a short pointer at the chosen tool's own guidance, under the new heading "Code research: the project's tool, not agents". The time-injection snippet is retired with them. `/bindwright:setup` offers to take the three old sections out of `~/.claude/CLAUDE.md`, and `/bindwright:remove` takes them out with the rest.
- **The project `CLAUDE.md` loses three repeats.** "Code research" (the same rule as `token-efficiency.md`), the "During" line of Sessions (`task-tracking.md`) and "Rules loaded on demand" go, and `docs/lazy/README.md` stops shipping: rules with a `paths:` line took its place. `/bindwright:update` offers to delete an unedited copy. When the project keeps rules in `docs/lazy/`, it says the pointer to them is gone and offers to add one back or to move each rule into `.claude/rules/` with a `paths:` list.
- **The CI-watching fallback moves out of `token-efficiency.md`.** The Monitor steps and the background loop, needed only where the ci-watch mod is not loaded, now live in `docs/ci-watching.md`, word for word, and § Watching CI points there. Each session loads about 1k characters less.
- **`tracker.md` holds only the commands for the project's own tracker.** A project with a board no longer loads the no-board commands, and one without a board no longer loads the board commands or the board-visibility check. The rule drops from about 5.6k characters to 5.1k with a board and 3.5k without one. Where GitHub apps are allowed, adding a board later is one line in `.bindwright/project.json` and `/bindwright:update`, which the no-board rule says.
- **`/bindwright:doctor` says where the start-up load comes from.** Its count of what Claude Code loads at session start now splits the total between the repo and `~/.claude`. When the helper is older than this check, the report says the load was not measured and that `/bindwright:update` brings the helper current. It also names how much of auto memory's index (`MEMORY.md`) loads on top, counting only the first 200 lines or 25KB that Claude Code reads, and says when the index is past that limit, so the rest of it never reaches a session. The skill hands the doctor the index Claude Code names in the session's own instructions, so the figure follows Claude Code's choice of memory folder wherever it is, and the note is left out when the session has no auto memory.
- **`/close-session` keeps setup history out of the hand-off.** The issue's current state and the hand-off file now leave out how the assistant's own rules, hooks or plugin changed along the way, unless that change was the work, so the next session reads where the project stands and nothing else.
- **The code-style profile loads only when a session reads code.** `/bindwright:code-style` now opens the profile with the same list of code files the clean code rule uses, so a session that never touches code no longer carries it, which saves about 5k characters there for a typical profile. `/bindwright:update` offers to add the list to a profile an earlier version wrote.
- **The clean code and testing rules load for more languages.** `clean-code.md` and `testing.md` load only when a session reads a code file, and their list of code files now also names Vue, Svelte and Astro components, `.mts` and `.cts`, more C and C++ file types (`.cxx`, `.hh`, `.hxx`, `.inl`), Objective-C, F#, Visual Basic, Groovy, Erlang, Haskell, OCaml, Clojure, Zig, R, Julia, Perl, shell and PowerShell scripts, SQL, MQL4 and MQL5, and HLSL, GLSL and Unity shaders. Before, a session working only in one of those never loaded the two rules. `code-size.md` keeps its list, since the size check measures it too: each language row the rule keeps covers that language's file types, and `Other` takes the listed types no row claims, so a longer list would change what `Other` measures.
- **The visual rule comes only where people see something.** `/bindwright:setup` used to write `visual.md` into every project. It now reads the repo and leaves the rule out of a library, a command-line tool, a service with no pages, scripts, docs or config, which saves about 2.1k characters at each session start. The plan names that answer, so it can be changed there. `task-tracking.md` no longer points at the visual checkpoints when the rule is off. A project set up earlier keeps its rule; set `uiRule` to `false` in `.bindwright/project.json` and run `/bindwright:update` to drop it.
- **`/bindwright:update` offers to delete every file the setup no longer writes.** A file the templates or the saved answers stopped producing was offered for deletion only when the repo had never changed it; one with the repo's own edits was just mentioned, and after that update no record named it, so it kept loading at every session start. The update now shows what the repo changed in such a file and offers to delete it too, and says it will not name either kind again. It also offers to take out the global instructions sections the additions no longer ship, which only `/bindwright:setup` offered before.
- **Issue form changes land on `main` first, like workflow changes.** GitHub reads issue forms and templates only from the default branch, so one merged into `develop` stayed hidden from everyone opening an issue until the next release. `releases.md` now says so, and `git.md` sends those changes to a `hotfix/<name>` branch.

### Fixed

- **The guard's note on a partial `gh run rerun` leaves `--failed=false` alone.** gh reads `--failed=false` as "re-run every job", but the note counted it as a partial re-run. A flag now counts only when a space, an operator that ends its command (`;`, `|`, `&`), a closing parenthesis or the end of the input follows it, so a flag with a value written onto it is left unread. The merge-style note reads its flags the same way.
- **ci-watch wakes the session when a PR's repo has no CI.** A push to a repo with no workflows and no other checks ended its watch quietly after 10 minutes, so a session waiting for the wake waited for good. The watch now wakes once to say no check will come, so the session checks the PR itself and finishes it.
- **ci-watch says so when a deep review the review gate waits for never starts.** With `needs-deep-review` on, the gate stays pending until a deep verdict comes, so a deep review that never started left the watch saying "stuck pending" only after its full hour. About twenty minutes after the push (fifteen to notice the owed review, then five more for its run to be created), with only the review's own checks left, the watch now looks for a deep-review run for the PR that is still queued or running and, when there is none, wakes the session to tell the user, since the review rules leave starting a review to them.
- **`/bindwright:doctor` offers to bring the helper up to the plugin's version itself.** A helper left on an older version, after plugin auto-update moved the plugin in a session that ran no other Bindwright skill, was reported with `/bindwright:setup` or `/bindwright:update` as the fix, which only the user can start. The doctor now offers the one install command the other skills run, under the same install lock, and checks again with the new engine once it is in.
- **The size check names new files it cannot measure yet.** It measures only what git tracks, so a new file run before `git add` read clean on this computer and then failed the check in CI. It now lists each new file of a measured type that git does not ignore, so it gets added and measured before the push.
- **The size check measures `.mts`, `.cts`, `.hxx` and `.inl` files with their own language's limits.** A language row in the size rule covers its file types whatever the rule's file list names, but these four were missing from their rows. So most projects did not measure them at all, and one whose list named them measured them against `Other`, where a TypeScript module could grow to 1 200 lines instead of 800. Now every project that keeps the JavaScript / TypeScript row measures `.mts` and `.cts`, and every one that keeps the C / C++ row measures `.hxx` and `.inl`, whether or not its list names them. A file already past its language's limits, a line over 120 characters included, shows as a new breach on the next PR, and a `.hxx` or `.inl` breach the baseline recorded under `Other` that now falls inside the C / C++ limits leaves a stale baseline line, which the check refuses. `python .github/scripts/size_check.py --write-baseline` settles both. `/bindwright:setup` now picks the size rule's file types from the longer list the clean code rule uses, so a project with Vue, Svelte, MQL5 or shell files gets them measured from its first setup. The template's own list stays as it was, since every project set up earlier has its own copy of that line and changing it would make each one's next update stop on a conflict there.
- **The attribution guard and the version check never run a program the repo ships in any of its folders.** Each looks up `node` (and the version check and its check script also `git`) on PATH, and skipped one only when it sat in the project's top folder or the current folder. A repo that put its own copy in a subfolder that PATH names, as direnv's `PATH_add bin`, an activated in-repo `.venv`, Hermit's `bin` or `node_modules/.bin` do, still had it run, before the permission prompt. All three now find the outermost repo's top folder from wherever the command runs, a submodule included, skip every PATH folder inside the repo and run the next match, the user's own, so a project with its own toolchain on PATH keeps working. With no match outside the repo, the guard's message says so. Outside any repo, and in a repo at the home folder or above it, which holds the user's own installs, only the exact folder is skipped; when the home folder cannot be found, no repo counts as holding it.

## [v7.17.1] — 2026-11-24

v7.17.1 has the deep review read review-workflow.md too.

### Fixed

- **The deep review reads `review-workflow.md` too.** The deep review prompt named only `review-tiers.md` as the project's review rules, so the steps that moved into `review-workflow.md` in v7.17.0 (how a PR that edits the review workflow merges, the first setup PR, a broken gate) never reached the deep reviewer. It now reads both when the project has them; `/bindwright:update` brings the change.

## [v7.17.0] — 2026-11-24

v7.17.0 has `/bindwright:doctor` add up the instructions Claude Code loads at session start, and trims the review and git rules.

### Added

- **`/bindwright:doctor` adds up the instructions Claude Code loads at session start.** It counts each `CLAUDE.md` and every rule with no `paths:` line, in the repo and in `~/.claude`, names the three largest, and warns from 120k characters, four fifths of Claude Code's 150k limit, with what can move out: a rule with a `paths:` line loads only when Claude reads a file it matches.

### Changed

- **The review rules load less text at every session start.** How a PR that edits the review workflow merges, the steps for a repo's first setup PR and the recovery for a broken review gate moved from `review-tiers.md` into a new `review-workflow.md`, which loads only when a session reads a workflow or gate file. `review-tiers.md` drops from 12.4k to 8.1k characters and keeps a pointer that says when to read the new rule; `/bindwright:update` adds the new file.
- **The git rules load less text at every session start.** How releases are numbered and tagged, the cascade that carries a release or hotfix back into the integration branch, and where a workflow change lands first moved from `git.md` into a new `releases.md`, which loads only when a session reads a changelog, a file that carries the version (`VERSION`, `package.json`, `pyproject.toml` and the like) or a workflow. `git.md` keeps a short section with the cascade rule, the branch a workflow change starts from and when to read the new rule, and drops from 16,451 to 14,416 characters in the template, or from 7,098 to 5,488 in a Gitflow bind with merge commits like this repo's; `/bindwright:update` adds the new file.

### Fixed

- **A trunk-based project's first setup PR no longer points at a `develop` branch.** The steps for the PR that first adds the review workflows told every project to cascade it into `develop` and protect both branches. A trunk-based bind now says to protect `main` once it merges. A Gitflow bind with `main` as the default keeps the cascade into `develop`. Where `develop` is the default, the PR targets `develop`, needs no cascade, and the steps name both branches to the setup script, which on its own protected only `develop`.

## [v7.16.1] — 2026-11-23

v7.16.1 lists the project docs that still name an old action pin, searching with FindWright when it is installed.

### Fixed

- **The update lists project docs that still name an old action pin.** When an updated workflow moves a `uses:` pin, the update now searches the repo's other tracked files for the old pin and lists each hit for the user to update, the way it already lists docs that name the old Bindwright version. A project that records its CI setup in a doc found the stale pin only when the review flagged it after the push.
- **The update's searches for an old version or pin use FindWright when it is installed.** They were written as `git grep`, which FindWright's search hook refuses in a repo it indexes, so a session had to find another way. The update now names FindWright's `search` tool first and keeps `git grep` for a repo without it.

## [v7.16.0] — 2026-11-23

v7.16.0 runs the skill contracts step on one engine command.

### Added

- **The skill contracts step runs on one engine command.** `/bindwright:setup` and `/bindwright:update` build the project's skill-check contracts with `home.py skill-contracts <repo>` instead of asking the session to filter the template's example file by hand. It prints the new steps, the project's current ones and which case holds, and `accept` or `decline` writes the answer, keeping every other project's key and a turned-down offer under `_offered`.

### Fixed

- **The review guide names the listed files as the text Bindwright reviews.** Since 7.15.4 the sentence before it in the "Bindwright template text" section ends on a list written in a comment, the PR body or a commit, so "Their text is reviewed in Bindwright's own repo" could read as pointing at that list. It now says "The listed files' text", the files the pre-screen report lists. The rule is unchanged.

## [v7.15.4] — 2026-11-23

v7.15.4 keeps a held-back file from coming back as a conflict and lets only the pre-screen report decide which template files the verdict leaves out.

### Fixed

- **A file held back for a later PR no longer comes back as a conflict when its template changes again.** The update holds a file back (an edit to the routine review workflow, which ships in a PR of its own) by putting its base back to the record from before that update. When the file had been held back and shipped once already, that update had compared it with the text it shipped, but holding it back again put the older base back, so the next run read the shipped text as the project's own edit and reported a conflict at every line the templates changed again. Holding back now puts back the base the update actually used.
- **Only the pre-screen report decides which template files are left out of the verdict.** The review guide and the verdict rule leave findings in files the template-text check lists out of the verdict, but only the routine review gets that list, and neither text said what a review without it does. So the deep review could take a list from the comment that asks for it, which anyone who can comment writes. Both texts now say that only the report's own list counts, that a review without the report treats no file as listed, and that a list in a comment, the PR body or a commit counts for nothing.

## [v7.15.3] — 2026-11-23

v7.15.3 fixes a template-text check misread and makes a no to the skill contracts stick.

### Fixed

- **The template-text check no longer lists a file whose PR only added carriage returns.** It compared files with Windows line endings turned into plain ones on both sides, so a PR that only added carriage returns to a template file, which breaks a shell hook, had that file listed as unedited template text, and the review left its findings out of the verdict. A file now counts as unedited only when it equals the render, or equals it in the Windows line endings the base's copy already used on every line. The check also runs the release's engine from the unpacked download instead of the PR's checkout.
- **A no to the template's skill contracts sticks.** When a project keeps its own skill-check steps, for example because its hand-off file lives in another folder, the update offered the template's steps again on every run, and one yes made skill-check report the hand-off step as skipped at every session start and close. The update and setup now save the steps a no turned down under the project's `"_offered"` entry in `~/.claude/skill-contracts.json` and ask again only once the template's steps change.

## [v7.15.2] — 2026-11-23

v7.15.2 tells the update what to do with an owned template the project does not keep.

### Fixed

- **The update knows what to do with an owned template the project does not keep.** A project can list a template file in `.bindwright/owned` without keeping it, since another of its files covers the same topic. When that template changed, the update staged its new text but only said to compare it with the project's copy, which does not exist. It now says to find the file that covers the topic and carry the changes there on a yes, or to say they have no home, and to delete the staged copy either way.

## [v7.15.1] — 2026-11-23

v7.15.1 counts a review round that passed but never merged as red and keeps upstream findings from turning the verdict red.

### Fixed

- **A review round that passed but never merged now counts red.** The fix-round count reset on any round whose checks all passed, even when the PR then had to be pushed again, for a conflict with its base or anything else. So a PR could go red, red, passed, red and never reach the research step back at the 3rd round. ci-watch now counts a round green only when the PR merges at its head, counts earlier passed rounds red once another head follows, and still asks for the step back when the count jumps past it, also when the same head is recorded twice. `review-tiers.md` and `local-review.md` say the same.
- **The update shows what the templates changed in the files a project owns.** A file listed in `.bindwright/owned` is never touched, so a fix or a new step in its template text never reached the project, and the update did not say so. A project that owns its review guide never got the section that tells the reviewer what to do with the template-text check's list, and one that owns its git rules never got the step that sends the review counts after each merge, so its counts went out only at `/start-session`. The update now checks for both: it offers the guide section when the guide lacks it, and the counts step when owned git rules lack it. From this release on it also lists every owned file whose template text changed since the last update (`owned_changed` in the engine's report) and stages its new text in `.bindwright/incoming/`, where it waits through later updates until it is settled, then shows each change and carries it into the project's copy on a yes. That list starts with this release's changes, since earlier updates already recorded the template text of owned files.
- **Upstream findings no longer turn the verdict red.** The review guide tells the reviewer to put findings in Bindwright's own template text under an "Upstream" heading, but a line there that opened with 🔴 or "Blocking" still blocked the gate, and a project's own rule that every written finding is blocking turned the list red. The guide now says to write those lines as plain text and that a review with only upstream findings is 🟢, the verdict rule in `review-tiers.md` says the same, and the update quotes a blocking-on-any-finding rule the project wrote itself and offers one sentence that leaves the upstream list out of it.
- **The template-text check verifies the wheel it runs.** The pre-screen check downloaded Bindwright's Python package from the release page and ran its engine without checking the file, so a swapped release file would have run inside the review job. It now checks the download against the SHA-256 in the base branch's `.bindwright/helper.json`, the same pin the review jobs install the helper from, so a PR cannot pick the hash. A wheel that does not match, a base with no pin, or a PR that moves the release (the update PR itself) lists nothing, and every file keeps its normal review. Setup and the update now write that pin for every project with the review gate, not only those whose attribution guard ships in the repo, so the check keeps listing files there too.

## [v7.15.0] — 2026-11-23

v7.15.0 adds a question form to the issue forms setup writes.

### Added

- **A question form among the issue forms setup writes.** The new-issue page offered a "Question / discussion" link to the project's Discussions page, which a new GitHub repo has turned off, so with blank issues off a question had nowhere to go. Setup now writes a short question form instead, and the forms link no page outside the repo. A project that already has the old link keeps it until the update offers the change.

## [v7.14.1] — 2026-11-22

v7.14.1 has the review gate's settings file name every value that is not the gate's default.

### Fixed

- **The review gate's settings file names every value that is not the gate's default.** Its header named only the check folder, so a project that turned off the attribution scan or automatic deep reviews was told every other line kept the default. The header now names those two as well when setup turns them off, and the settings test checks it for both answers.

## [v7.14.0] — 2026-11-22

v7.14.0 lets the review tell Bindwright's own text apart from the project's.

### Added

- **The review tells Bindwright's own text apart from the project's.** Setup and update ship a pre-screen check into `.github/review-checks`, now the default `prescreen.dir`, that renders the setup with the Bindwright release the PR's `.bindwright/pristine.json` records and the base branch's answers, and lists each changed file whose text equals that render. The review guide says a finding in the content of a listed file does not block the PR: the reviewer lists it apart and the author reports it upstream with `/bindwright:report`, while anything the PR removes by returning a file to the template text still blocks. The release is downloaded only from Bindwright's release page and is never older than the base's, and any failure lists nothing, so every file keeps its normal review. A project that names another check folder copies the check there.

### Fixed

- **The review rules no longer suggest closing and reopening a PR to start its checks.** A second run on the same head commit writes into the first run's gate check, and the merge then reports `Review gate` as expected although it passed. `review-tiers.md` now says to push a commit, an empty one if nothing else changed, also to re-run the review after a fix that touches only the PR body.

## [v7.13.3] — 2026-11-22

v7.13.3 keeps an existing helper pin current on update.

### Fixed

- **`/bindwright:update` keeps an existing helper pin current.** It moved `.bindwright/helper.json` only when the repo had its own copy of the attribution guard hook, so a repo whose guard lives in the home folder kept an old pin while its record moved on, although its review workflows read that pin on every run. The update now also moves a pin the repo already has.

## [v7.13.2] — 2026-11-22

v7.13.2 stops counting a review cancelled during triage as a red round.

### Fixed

- **ci-watch no longer counts a review run cancelled during triage as a red round.** A cancel early in the review run, by a newer push or by hand, leaves its triage, trigger and pre-screen jobs cancelled beside the failed gate, and ci-watch did not know those jobs as the review's own, so it counted a fix round although nothing was reviewed; on one PR it became the 10th red round and set off the hard stop. They now count as review jobs, so such a run keeps the count while no review of it was posted, as an errored run already did.
- **The review rules say what to do after a review-workflow PR merges.** An open PR whose review ran on the old copy of the workflow cannot post its review ("The bot token exchange failed three times"), and a re-run fails the same way. `review-tiers.md` now says to wait until the new copy is on the PR's base branch, after the cascade or release that carries it there where that is not the default branch, then merge the base branch into the PR and push, which starts a run on the new copy.

## [v7.13.1] — 2026-11-22

v7.13.1 fixes two edge cases in how the global hooks folder is found.

### Fixed

- **A `~/.claude/hooks` folder that is itself a link is left alone.** When the whole hooks folder links into a dotfiles repo, `home.py hook-status` reported every hook in it as not linked, so `/bindwright:update` recorded them and the helper then refreshed them through the link. Such a folder now counts as linked: `hook-status` says so, `adopt-hook` refuses it and the helper writes nothing through it.
- **`home.py hook-status` finds the hooks under a home folder spelled with `..` or a doubled separator.** It compared the settings entries against the hooks folder as given, while `install-hook` writes them from the normalised path, so such a home listed none of the hooks Bindwright installed.

## [v7.13.0] — 2026-11-22

v7.13.0 brings the global hooks installed before their record current on update.

### Added

- **`/bindwright:update` brings the global hooks installed before their record current.** The helper refreshes each hook in `~/.claude/hooks/` that setup recorded, but one installed before that record existed was never refreshed, so an early setup kept its attribution guard and push guard from that day. `home.py hook-status DIR` lists each shipped hook the settings run from `~/.claude/hooks/`, whether it is recorded, whether its files match the shipped ones and whether any is a link. An unrecorded hook that matches is recorded without a question by the new `home.py adopt-hook FILE`, which leaves its settings entry as it is; one that differs is reinstalled with setup's flags on a yes; a linked one stays. From then on the helper keeps each recorded hook current.

## [v7.12.0] — 2026-11-22

v7.12.0 brings the installed mods current on update and looks up five solutions at every step back.

### Added

- **`/bindwright:update` brings the installed mods current.** Setup copied each mod into `~/.claude/mods/` once, and nothing after that touched the copy, so a plugin update never reached it and every computer kept the mods of the day it was set up. Setup now records a hash of each file it installs, and the update compares the installed copy with the plugin's: a file the user never edited takes the new text, a file the template dropped goes, and a file the user edited stays as it is, with the new text written beside it as `<file>.new`. A mod installed before the record existed is listed file by file and updated on one yes, except its lists of the user's own entries (the `hooks/rules.ts` of runners, shared-pc and usage-guard), which stay with the new text beside them. `home.py` gains `mod-status DIR` and `update-mod DIR [--adopt]`.

### Changed

- **Every step back after repeated red review rounds looks up five solutions.** The research a PR owes after its 3rd, 5th and every red round from the 6th took three lookups, and five only from the 8th; it now takes five each time, so the first step back already compares enough options. ci-watch holds edits, commits and pushes until five distinct lookups ran, and `review-tiers.md`, `local-review.md` and the mods README say the same.

### Fixed

- **ci-watch no longer reports a PR that conflicts with its base as passed.** GitHub starts only some checks on such a PR, so the watch saw the one that ran pass and woke the session with "all 1 checks settled with no failure". When a watch settles with no failure, it now asks GitHub whether the PR can merge, and on a conflict its wake says to merge the base branch in and push. That pass counts as no review round, and it no longer lifts a step back.

## [v7.11.6] — 2026-11-22

v7.11.6 says in the deep review's log where a review goes when its credits run cannot start.

### Fixed

- **The deep review's run log says where a review goes when its credits run cannot start.** When the review app's token exchange returned no token, the warning said the deep review ran on the subscription, but with the API key set the next attempts run on the key. It now says the review runs on the action's attempts, as the warning for a failed Claude Code install already did, and the comments beside it name the deep workflow's own "Pick the fallback's account" step. Only the wording changed. A repo takes it with `/bindwright:update`.

## [v7.11.5] — 2026-11-22

v7.11.5 runs a review's main model on a later account when the repo has neither the API key nor the first account's token.

### Fixed

- **A review runs its main model on a later account when the repo has neither the API key nor the first account's token.** With only `CLAUDE_CODE_OAUTH_TOKEN_2` to `_5` set, as when the first account's token comes off to keep reviews off a spent plan, the main attempts of both review tiers ran with no credential, so every review fell to the backup model. They now run on the first account whose token is set, the account the backup also starts from; the run says so in a notice, and the review summary names that account. `setup-review-gate.sh --check` now counts that setup as complete instead of reporting the first token missing. A repo takes the fix with `/bindwright:update`.

## [v7.11.4] — 2026-11-22

v7.11.4 merges a JSON file whose keys the repo reordered.

### Fixed

- **An update merges a JSON file whose keys the repo reordered.** When a repo keeps the keys of `.claude/settings.json` in another order than the templates (its `hooks` block last, say), the line merge read the moved block as deleted, so every change to the hooks came back as a conflict, and taking the templates' side wrote the `hooks` key twice. When the line merge clashes on a `.json` file whose three versions are JSON objects, the update now merges them key by key: the repo's key order and indentation stay, keys only the templates add go at the end of their object, and a key both sides changed differently is still a conflict. So is a file with a kept section the merge would change, a key repeated within its object, an indent past 10 characters, or text the merge proposals already leave to a hand merge, since the two engines would not read or reprint it alike: a number that is not a whole number between -(2^53 - 1) and 2^53 - 1, an all-digit key, half of a surrogate pair, or nesting past 64 levels.

## [v7.11.3] — 2026-11-22

v7.11.3 makes the attribution guard read a command on a busy computer instead of letting it through.

### Fixed

- **The attribution guard reads a command on a busy computer instead of letting it through.** When the guard's parser took more than 6 s, a git call whose subcommand is built at run time (`git "$@"`, PowerShell's `git @args`) passed unread. Each parse now has 20 s and every parse of one command 27 s, and the guard's hook is stopped at 30 s instead of 10 s, as the version check already is. The version check's own parse has 20 s too. A repo takes the new limits with `/bindwright:update`; a guard installed in `~/.claude` takes the 30 s the next time setup installs it.

## [v7.11.2] — 2026-11-22

v7.11.2 names the backup's account in the Review gate summary and merges a held-back file cleanly on the next update.

### Fixed

- **The `Review gate` summary names the account the backup ran on.** With the API key and only later accounts' tokens, when the step that picks the backup's account fails, the backup runs on the first account that has a token, but its label said plain "(backup)", which reads as account 1. The step that picks who pays now records that first account, and the backup's token and its label in both review tiers read the same one.
- **A file held back from an update merges cleanly on the next one.** When an update leaves a file out of its PR with `--keep-base` (the review workflow, which ships in a PR of its own), the record now also keeps the text it held back. Once the repo holds exactly that text, the next update takes it as the file's base, so the file updates instead of coming back as a conflict made of template changes alone.

## [v7.11.1] — 2026-11-22

v7.11.1 fixes review account picking when a repo has the API key and only later accounts' tokens.

### Fixed

- **A repo with the API key and only later accounts' tokens gets its first review attempt again.** With an `ANTHROPIC_API_KEY` secret and account tokens only from `CLAUDE_CODE_OAUTH_TOKEN_2` to `_5`, no first `CLAUDE_CODE_OAUTH_TOKEN`, the first review attempt of both tiers (and the deep tier's same-model retry) had no credential at all and failed at once, so only the backup reviewed. Those attempts now run on the key, and the `Review gate` summary names them as on the API credits; the backup still runs on the account it picks.
- **The key-only notice names the plan-credit limit.** When the API key is the only payer, the run's notice now says that a key holding only a plan's monthly credits pays for the first run alone, since the review action is refused those credits. With the key and only later accounts' tokens, a notice says the same about the attempts on the first account.
- **The backup finds an account when its account check could not run.** When the step that picks the backup's account fails or is skipped, the backup now runs on the first account that has a token, so a repo with only `CLAUDE_CODE_OAUTH_TOKEN_2` to `_5` no longer sends it out with an empty one.
- **`setup-review-gate.sh --check`** takes the API key with only later accounts' tokens as a complete setup, instead of reporting `CLAUDE_CODE_OAUTH_TOKEN` missing.

## [v7.11.0] — 2026-11-22

v7.11.0 asks in setup how the AI reviews are paid for and lets them run on an API key alone.

### Added

- **Setup asks how the AI reviews are paid for.** Your Claude subscription only (recommended), API credits first and then the subscription, or an API key only, each with what it costs you. Many plans come with monthly API credits, so the reviews can spend those before your plan's usage.
- **The reviews run on an API key alone.** With an `ANTHROPIC_API_KEY` secret and no account token at all (`CLAUDE_CODE_OAUTH_TOKEN` to `_5`), every attempt of both review tiers, backups included, runs on the key, and the `Review gate` summary names those runs as on the API credits. Before, every attempt after the first needed a subscription token.
- **`set-review-tokens.sh --api-key`** asks for the API key with the input hidden, like the account tokens, and sets it as `ANTHROPIC_API_KEY` in the same sweep; `--accounts 0 --api-key` sets the key alone. A key typed where an account token belongs is refused.
- **`setup-review-gate.sh --check`** takes an API key with no account token at all as a complete setup instead of reporting the token missing.
- **The plugin's README says what setup changes and how to get help.** Four example prompts, the parts of setup that change how Claude Code behaves in later sessions (each asked one at a time, all plain text) and what `/bindwright:remove` leaves in place, where the helper's scripts come from and how they are checked, and how to troubleshoot with `/bindwright:doctor` and `/bindwright:report`.
- **Releases can leave the plugin directory's copy alone.** While the repository variable `DIRECTORY_HOLD` is set, a release still ships to GitHub and the wrights marketplace, but the `plugin` branch the directory reviews stays put, since each push there restarts the review of the version waiting on it.

## [v7.10.2] — 2026-11-22

v7.10.2 stops reading a subshell inside a subshell as arithmetic.

### Fixed

- **A subshell inside a subshell is no longer read as arithmetic.** The command reader the ci-watch and tasks mods share took every `((` as the start of arithmetic and hid what followed it, so in `((cd sub); git commit -m x)` the commit was not held, and in `((cd sub); git push)` no watch started. It now reads `((` the way bash does: as arithmetic only when the parenthesis that closes the second `(` is followed straight away by another `)`.

## [v7.10.1] — 2026-11-22

v7.10.1 stops a here-doc written `<<\EOF` from hiding the commands after it.

### Fixed

- **A here-doc written `<<\EOF` no longer hides the commands after it.** The command reader the ci-watch and tasks mods share did not take `<<\EOF` as a here-doc, so an apostrophe in its body, such as "don't", read as an open quote and hid every later `git commit` and `git push`: the commit was not held and no watch started. A shift such as `(( a<<b ))` inside a quoted `$(...)` no longer opens a here-doc that is not there.

## [v7.10.0] — 2026-11-22

v7.10.0 holds a commit until the task list is current.

### Added

- **A commit waits until the task list is current.** With the tasks mod, a `git commit` from the main session is held until the list has changed since the previous commit, so each commit puts what it does on the task it belongs to. The hold lists every open task with its hold and description, so each one is checked against what is true now, and the first file edit after a change names the task in progress. Reading or listing the tasks does not release it. A session with no task tool to release it, and the first commit after a `/clear`, are covered: the first lets every commit through, the second holds like a new session. `task-tracking.md` asks for the same before each commit where the mod is not installed.

### Fixed

- **The ci-watch mod reads pushes and commits the way the shell does.** A `#` comment with an apostrophe in it, an escaped quote, a `<<` inside a quoted message that runs over several lines, and arithmetic such as `$((1<<n))` could hide a real `git push` or `git commit` written after them, so no watch started. The command is now read one character at a time, tracking the quote, here-doc or here-string it is in. A bare `git` followed by a long run of `--flags` no longer slows every shell call: 22 flags took 82 ms and each one more doubled it, and now 200 take under a millisecond.

## [v7.9.0] — 2026-11-22

v7.9.0 writes PR bodies that read like a person explaining the change, and reads Windows drive paths in the attribution guard.

### Changed

- **PR bodies read like a person explaining the change.** `git.md` § Pull requests, the PR template and the contributing guide no longer ask for 1-3 bullets: a body gives the outcome first in a few plain sentences, says what the change does before naming a file or function, keeps lists for steps and checks, and drops hedges, em dashes and hype, in a professional tone. The reply style points PR bodies at that section (#1160).

### Fixed

- **The attribution guard reads Git Bash drive paths on Windows.** A body file given as `/p/notes/body.md` was looked for at `P:/p/notes/body.md`, so the guard could not read it and refused the commit or PR. It now reads both files such a path can name, drive P's `notes/body.md` and `\p\notes\body.md` on the command's own drive, since Git Bash leaves some arguments unconverted, and refuses the call when either holds an attribution line or neither exists. The same goes for a folder change before a relative body file (#1164).
- **A WSL `bash` started from PowerShell can name its body file as `/mnt/p/...`.** The guard looked for that path on the current drive and refused the call; it now also reads it as drive P, where WSL finds it (#1166).

## [v7.8.0] — 2026-11-21

v7.8.0 stops a session from writing repository secrets and lets the review-token sweep reach your organizations' repositories.

### Added

- **A session can no longer write repository secrets.** The guard refuses `gh secret set` and `gh secret delete` with a note to hand the user the command, since a test run can overwrite the real secrets and that cannot be undone; being irreversible, this rule enforces from the start instead of observing first. `set-review-tokens.sh` itself stops when Claude Code started its shell (`CLAUDECODE=1`), however the call is spelled, so it runs only in the user's own terminal.

- **The review-token sweep can reach your organizations' repositories.** `set-review-tokens.sh --orgs` also sets the tokens in every repository with the review of each organization you administer, beside your own. It needs the `read:org` scope, and any failed lookup stops it before anything is written, naming `gh auth refresh -s read:org` and `--repo`. A run without `--orgs` works as before.

### Fixed

- **A review that never got to post no longer counts as a red round.** The ci-watch mod counted every failed review gate as a fix round, so a review run that errored, found no account with room, had its post refused or was cancelled pushed a PR toward the research step and the hard stop with nothing to fix. Now such a round keeps the count where it was, and the wake says the review never got to post and asks to watch the re-run. A review that was posted counts, whatever it says, as does every other red round and any round the mod cannot read (#1150).

## [v7.7.1] — 2026-11-21

v7.7.1 fixes a helper install race and a CI review that waited for input until its timeout.

### Fixed

- **A Python-only helper install no longer races another session's.** With Python and no Node, setup and update installed the helper with a plain `pip install`, so two sessions updating at once could write into the same folder together. The Python engine now has `home.py helper-install`, which takes the same install lock the Node helper uses, checks the download against the plugin's pin, and answers ready, busy or error, as the Node install does.
- **A CI review no longer sits until its timeout waiting for input.** The review workflows started the Claude Code CLI with its standard input left open, so a run could wait on input that never came and hold the job until it timed out. Both review workflows and the account check now start the CLI with its input closed (#1133).

## [v7.7.0] — 2026-11-21

v7.7.0 notices a background run that goes quiet and dates each memory entry with its source.

### Added

- **ci-watch notices a background run that goes quiet.** A background shell or subagent the session started whose output file stops growing for 30 minutes, with no notice that it finished, wakes the session once with its name and the output file to read, so a hung or killed run is no longer waited on for good. A run that reports back is forgotten.

### Changed

- **Memory entries carry the date they were written and their source.** The memory format setup teaches adds `written:` and `source:` lines, and the monthly pruning pass also lists entries older than 90 days or with no date, to confirm or drop. The pass is now offered at `/start-session` too, whichever ritual runs first that month, so a session that never closes still gets it.
- **The security rule names scripts loaded from another party's server.** A web page that loads a script from someone else's CDN runs whatever that server sends, so the rule now says to pin such a script to an exact version with an integrity hash, or serve a copy from the project, under a Content-Security-Policy that names the allowed sources, and to keep scripts their vendor changes on purpose (tag managers, A/B testing) off pages that handle sign-ins or payments.

### Fixed

- **The AI reviews move to another account only when the plan is spent or the token is refused.** The check that picks the backup's account now treats any other failure, such as a network error, as a reason to stay on the account it tried, so a passing blip no longer spends another account's window. Each check also runs with only its own account's token, in a home folder of its own, and the step stops after 12 minutes at most.

## [v7.6.1] — 2026-11-21

v7.6.1 still pauses another account's window when it runs hot after an early reset.

### Fixed

- **After an early reset, another account's window still pauses when it runs hot.** An early reset fenced the paused window and every older one for any login, so after a `/login` to another account whose window reset earlier, that account could not pause in it. The fence is now kept per account: the account that reset early still drops its stale readings, and every other account drops only a stale reading of that exact window.

## [v7.6.0] — 2026-11-20

v7.6.0 runs the AI reviews on up to 5 Claude accounts and names the account each session runs on.

### Added

- **The AI reviews can run on up to 5 Claude accounts.** When a review fails and its first account has no room left, the backup review (and the deep review's fallback) runs on the next account that answers a one-line check, so a spent plan stops no pull request until its reset. Each extra account is a repository secret of its own, `CLAUDE_CODE_OAUTH_TOKEN_2` to `CLAUDE_CODE_OAUTH_TOKEN_5`; nothing is checked unless the review failed, and without those secrets the reviews run as before. Setup asks how many accounts the reviews use, and the new `.github/scripts/set-review-tokens.sh --accounts N` asks for each account's token once, with the input hidden, and sets them in every repository of yours that holds the routine review. `setup-review-gate.sh --accounts N` checks that each one is set.
- **usage-guard knows which account is signed in.** A pause records the account it was made on, from Claude Code's login record. After a `/login` to another account whose plan windows have room, the pause ends and the sessions resume their saved work. A session still reading the old account's figures never pauses again for those exact windows, while the new account's own windows pause as usual. A session that also holds an arm set by hand waits instead and shows a card after the switch, with "Lift it here" and "Lift in every session" (`/usage-guard lift`, `/usage-guard lift-all`), since that arm waits for the person.
- **session-facts names the account a session runs on.** The line every prompt carries adds the signed-in account's plan name (`| account Max`), read from Claude Code's login record, never an email. Running sessions follow that record, so after a `/login` to another account the next line names the new account and notes `| switched to Max` once.

### Changed

- **A usage pause gives each session its own resume.** When a plan limit pauses the sessions, each one is armed for the pause's wake on its own, kept apart from any arm set by hand with `/usage-guard arm`, so one session's resume can be cancelled alone: `/usage-guard disarm` and the pause card's new "Cancel resume (this session)" drop this session's resume and its own arm, and the other sessions still resume after the reset. A cancelled resume stays cancelled after a `/clear` or a restart. `/usage-guard disarm-global` (the card's "Cancel resume (all sessions)") cancels every session's resume, the arms set by hand included, and ends the pause. `/usage-guard cancel` still works as the earlier name of `disarm-global`.
- **The review workflows run claude-code-action v1.0.282.** Both workflows also take `AGENTS.md` from the PR's base branch, as the action itself does, and their prompts name it among the files that hold the base branch's copies.

### Fixed

- **A pull request that changes only `AGENTS.md` gets a review.** Claude Code and the review action read `AGENTS.md` as instructions, but triage filed it as docs and passed the PR without a review. Triage now always reviews it at any folder depth, as it does `CLAUDE.md`, and the review's first pass reads it in full.

## [v7.5.0] — 2026-11-18

v7.5.0 says in setup's plan what FindWright's own setup does next.

### Changed

- **Setup's plan says what FindWright's own setup does next.** With FindWright as the code-search tool, the plan names its plugin and then its own setup, which checks what FindWright still needs on the computer and in the project, shows its own plan of it and asks before it changes anything (FindWright 2.3.0 and later), so nothing FindWright installs rides on a yes that did not list it.

## [v7.4.0] — 2026-11-18

v7.4.0 has sessions take turns when they update or install the helper at once.

### Changed

- **Two sessions updating the helper at once take turns.** With Node running the helper and one already installed, setup installs the new one through the helper's own install command, under the lock the helper's update at session start already takes, so a second session waits for the first instead of writing the same folder at the same time. Setups that run the helper with Python, a first install, and a helper from before this release keep the plain steps, without the lock.

### Fixed

- **Two sessions installing the helper at once no longer delete each other's download.** Setup's helper install, which `/bindwright:update` and the other commands run too, downloaded the release file to the same path in every run and deleted it after installing, so a second session installing at the same moment could find its checked file gone and fail. Each run now downloads into a folder of its own and removes it on every way out, a failed download included.

## [v7.3.0] — 2026-11-18

v7.3.0 shows setup's whole plan before it changes anything, offers the recommended answers in one go, and sets up FindWright in the same run.

### Added

- **Setup shows the whole plan before it changes anything.** After the questions, `/bindwright:setup` lists every project file it will add or merge, each GitHub board or repo it will create, and every change to the computer (hooks, `settings.json` entries, mods, reply style, agent, code-search tool), then writes it on one "Apply all of this?"; the few steps that need something more from you, such as the verify skill or the code-style profile, still ask on their own. A no leaves the repo, `~/.claude` and GitHub as they were; until then setup saves no answer and changes nothing but what every run needs: the helper, which running the command installs, and, each on its own yes, the programs, the Git identity, `git init`, the removal of an older Bindwright's FindWright copy and finishing an earlier setup's merges. Lizard and the commit-check manager install after that yes, with no question of their own, since picking the check is the yes to them.
- **Setup offers the recommended answers in one go.** A first or project run starts with one question: the recommended answer for everything, or each choice. The recommended path still asks what has no safe default (who works on the project and whose it is, a public repo's work items, the review counts, replacing an existing reply style, named reviewers for pull requests, and any question that recommends no answer for the repo) and goes straight to the plan, which shows each answer it took with the warning its question would have given.
- **The weekly pin check holds the hand-pinned Bun to the review action's own.** The review workflows bring the Bun the action uses, with its version and checksums set by hand, so an action bump could keep handing it an older Bun unnoticed. `pin_check.py` now reads the `bun-version` of the action pinned in the same workflow, on GitHub at that commit, and lists a Bun that differs from it, or one it could not check.

### Changed

- **Setup sets FindWright up in the same run.** With FindWright as the code-search tool, `/bindwright:setup` installs its plugin and then follows FindWright's own setup from its install path, as `/bindwright:update` already does with FindWright's update, so its helper, model, registration, guidance, search hook and the project's fit are in place when setup ends, and only its tools wait for the next session. It used to end with a restart and `/findwright:setup` for the user to remember.
- **Running a Bindwright command is the yes to install its helper.** `/bindwright:setup`, `/bindwright:update` and the other commands that need the helper install or update the one the plugin pins without asking first, and say in one line what they installed, the way FindWright's setup already does. The helper is a requirement, so a no could only stop the run. The SHA-256 check and the stop on a failed install stay. `/bindwright:report` is now a command only you start, like the rest, so the assistant cannot run it, and the install, on its own.

### Fixed

- **The release version check no longer runs a pull request's own script in a CI review.** The hook ran `.github/scripts/version_check.py` from the checked-out repo, which in a CI review is the pull request's, so a reviewer command naming a release could run that pull request's code with the review's token. It now does nothing in a GitHub Actions run, where no release is made through the assistant. `/bindwright:update` brings the fixed hook into each project.

## [v7.2.0] — 2026-11-18

v7.2.0 brings every wrights plugin and helper current in one `/bindwright:update`, with plugin auto-update on by default.

### Added

- **One `/bindwright:update` brings every wrights plugin and helper current.** A plugin update left both helpers behind, and FindWright's waited for `/findwright:update`, a command a Bindwright user has no reason to know. The update now starts by refreshing the wrights marketplace and, on one yes, updating each installed wrights plugin that has a newer version, asking for a reload and a second run when Bindwright itself moved. After Bindwright's own helper, it runs FindWright's own update from FindWright's installed plugin, which decides for itself what is behind.
- **Plugin auto-update is on by default.** Claude Code leaves auto-update off for marketplaces outside Anthropic's, so a Bindwright or FindWright installed from the wrights marketplace stayed on its version until someone opened `/plugin`, which the phone app cannot reach. Setup now turns on Claude Code's own auto-update for the wrights marketplace in `~/.claude/settings.json`, without a question: new versions arrive by themselves a few minutes into a session, and the next start uses them. A computer set up earlier gets it at its next `/bindwright:update`; `/bindwright:setup global` turns it off, and `/bindwright:remove` takes it back out.
- **The helper follows the plugin by itself.** Once the plugin moves, by auto-update or by hand, the next `/start-session` installs the helper version the plugin pins, checked against its SHA-256 the way setup checks it, and says so in one line; a failure keeps the old helper and names `/bindwright:update`. The hook copies setup installed into `~/.claude/hooks` follow the helper too: right after it moves, a hook whose files all still hold exactly what was installed takes the new helper's text, its module folder included, and a refresh that fails is tried again at the next `/start-session`; a hook with any file you edited stays whole, and the line names it with the folder that holds the new text. Copies installed before this release start following from their next install. FindWright's helper does the same from FindWright 2.2.0, so one release moves both plugins and both helpers with nobody typing a command.

### Changed

- **FindWright's own setup carries what the agent needs to know about FindWright.** Bindwright wrote FindWright's tool list, lookup sequence, fallback marker and session-close hit rate into the files it binds, so a FindWright release that changed how its tools are used needed a Bindwright release too. With FindWright 2.2.0, `/findwright:setup` installs that guidance itself, and Bindwright keeps only the choice of FindWright, its install and one line pointing at `/findwright:find`. Close-session runs the step the code-search tool's own guidance names for the end of a session, and the grep-versus-tool count (`research-adherence.py`) now ships only for a custom tool: `/bindwright:update` offers to remove it from a FindWright project. Every FindWright release ships `/findwright:find`, with its fallback cases, so an older FindWright keeps its lookup steps; its session-close search report returns once FindWright moves to 2.2.0, which `/bindwright:update` offers.

### Fixed

- **An empty `CLAUDE_CONFIG_DIR` no longer sends the mods to the root of the drive.** The mods kept an empty value as set, so they read and wrote `mods-data/`, their settings and Claude Code's own files from paths such as `/mods-data/<mod>/`. They now treat an empty value as unset and use `~/.claude`, as the engine, the helper and the hooks already did; any other value is taken as given, the way Claude Code takes it.

## [v7.1.0] — 2026-11-17

v7.1.0 lets an update hold a file back for a later PR and keeps the review workflows clear of what the runner or an earlier job left behind.

### Added

- **`/bindwright:update` can hold a file back for a later PR without losing its change.** An update that changed the routine review workflow had to ship it in a PR of its own, but the record of what the update wrote already listed the new text, so the next update read the old copy as a local edit and kept it. The engine's new `--keep-base` puts a held-back file's record back to the one the update replaced, and the update skill runs it for every file left out of the commit, the workflows whose new action pins wait for a second PR included.
- **`/bindwright:update` offers the newer reply style.** A computer whose Straight Talk is an earlier Bindwright copy, unedited, is offered the current text, and it is replaced on a yes; a copy with the user's own edits stays as it is. `home.py style-status` tells the two apart from the fingerprint of every earlier shipped copy, kept in `straight-talk.retired.json` beside the style.

### Fixed

- **The layout check stops its browsers on a busy Windows machine too.** The query that finds them gave up after 20 seconds and read as no browsers, so a slow machine could leave a headless browser running; it now waits up to 60 seconds.
- **The review workflows install the attribution guard's parser offline.** The helper the CI review jobs install came with its pinned checksum, but npm could still fetch its dependencies from the registry unpinned, in a job that holds the review token; both workflows now install it with `--offline` from an empty cache of their own, and a missing package stops the step.
- **The review workflows ignore the runner's own curl and npm settings.** On a self-hosted runner reused between jobs, a `~/.curlrc` or `~/.npmrc` an earlier job left could change the downloads, the bot-token exchange or the CLI install; every curl now starts with `-q` and npm reads no user config. npm also reads no global config now (`etc/npmrc` in the runner's own Node folder), and the tests workflow's Go download skips the runner's curlrc too.
- **The review action's Bun ignores what an earlier job left on the runner.** The pinned review action installs its packages with Bun, which read a global `~/.bunfig.toml`, reused packages and compiled code from caches in the runner's home without checking them again, and came from a setup step that keeps any Bun already in `~/.bun/bin`. Both review jobs now give Bun an empty config folder and cache of their own, turn its runtime cache off, and on Linux bring Bun themselves, checked against the checksum Bun publishes.

## [v7.0.0] — 2026-11-17

v7.0.0 ships the plugin only through the wrights marketplace.

### Breaking

- **Bindwright's own marketplace is gone: the plugin ships only through the wrights marketplace.** This repo no longer lists the plugin in `.claude-plugin/marketplace.json`, so an install added with `/plugin marketplace add starfoxcom/bindwright` stops getting updates. Move it with `/plugin marketplace remove bindwright`, then `/plugin marketplace add starfoxcom/wrights` and `/plugin install bindwright@wrights`. An install from `starfoxcom/wrights` or the plugin directory needs nothing.

## [v6.0.0] — 2026-11-17

v6.0.0 needs CLI 2.1.295 or later and adds a verify skill, a version check for releases, a tool-rules guard and the rebuild after a 10th red round in a row.

### Breaking

- **Setup needs CLI 2.1.295 or later.** The guard hooks block a command when they crash or run out of time only from that version (`onFailure: block`); on an older CLI a guard that fails lets the command through. Setup now checks the version the session runs before it writes anything, offers the update, and stops on a no, since every setup writes guards. `/bindwright:doctor` names an older CLI wherever guard hooks run, in the repo or in `~/.claude`, not only where mods are installed.

### Added

- **Setup writes a verify skill that checks a change in the running app.** For a project with something to run (an app, a web page, a server, a game, a command-line tool), setup asks whether to check each change in the running app before it is committed, with what it catches and what it costs. On a yes it writes the project's own `/verify` skill from what it reads in the repo: how to start the app and know it is ready, how to reach the changed part, and what to look at, the layout check included for a web page. The session runs it before each commit of a change people can see or use, the visual rule names it in place of a plain headless start, and `/close-session` says whether it ran on each such change. The project owns the skill, so updates never touch it.
- **The reply style stays fresh in long sessions.** The CLI puts the output style at the top of a session, and the longer the session runs, the more it sits under, so replies drift from it. Setup now installs a hook with the reply style that restates the active style's own text with every prompt and after every 25 tool calls in a turn, so it is the last thing read before a reply; on a computer that already has the style, the next setup run adds the hook. It follows whichever style is in use, the project's setting first, and adds nothing for a built-in style, which has no file. Removing the reply style removes the hook. Under Straight Talk, the same hook also checks each finished reply, up to its first code block, for the slips a pattern can see (bold labels, em dashes and the banned filler phrases) and names them with the next prompt, so the correction points at the actual slip; a clean reply adds nothing.
- **A version check holds each release to its commits.** Setup finds how the project already numbers its releases (its tags, a `VERSION` file or its manifest) and offers to enforce it; with none, it recommends one for the kind of project: semantic versions for anything other code builds on, semantic versions with `-alpha.N`, `-beta.N` and `-rc.N` builds for a game or anything tested in stages before launch, calendar versions (a calver.org format such as `YYYY.MM.MICRO`) for an app or service shipped on a schedule, or none. `/bindwright:update` asks the same once in a project set up before. With either numbering it writes `.github/scripts/version_check.py` and, where the guard hooks live in the repo, a hook that runs it before `git tag <version>`, `gh release create <version>` and `gh pr create` from a `release/<version>` branch. For semantic versions it reads the commits since the last release tag and refuses a release smaller than they need: a `feat` needs a minor, a `fix` or `perf` a patch, and a `!` after the type or a `BREAKING CHANGE:` line a major (before 1.0.0, one step less), measured from the last release without a pre-release tag; pre-releases must come in order, alpha before beta before rc before the release. With a Keep a Changelog file, a release's section (not a pre-release's) must hold `### Breaking` for a major or a breaking change, and only where the version may break (before 1.0.0 a minor may), `### Added` or `### Changed` when a `feat` is in the range, and only `### Fixed` and `### Security` for a patch from 1.0.0 on. A shallow clone is refused until its history is fetched, since its older tags are missing. The hook reads each command the way the shell does, with the parser in Bindwright's helper, so a release command quoted in a message or a here-document is not taken for one. The parser is required: on a computer without the helper or Node, or for a command the parser cannot read, a command that may make a release is blocked with what to install, or how to turn the check off. For calendar versions it checks the format and that the version comes after the last one. A project that answers none gets nothing. The All settings page lists the new answer.
- **`/close-session` reports what FindWright saved.** With a FindWright helper that estimates it, the hit-rate step adds one line: an estimate, in dollars, of what the session saved in the main session and in helper sessions, counting only the extra turns a missed search costs, so it errs low. Before any miss is recorded, it says the saving is not measurable yet and why, and it names any model it could not price. With an older helper, the step reads as before.

- **A tool-rules guard refuses the shell patterns a session keeps falling back to.** Rules a session only remembers, it drifts from, so each "stop using X, use Y" correction is now a row in one guard, installed with the push guard in the repo and in `~/.claude`. Its first rows refuse an inline script holding a backslash (a here-document or here-string an interpreter reads as its script, `python -c`, `node -e`), which the shell or the interpreter changes before it runs; `gh run watch`; the size check chained with a commit or push; `git push` and `gh pr create` in one command; `git checkout <rev> -- <path>`; `gh pr merge --admin`; and, in Git Bash on Windows, a git object path that starts with a dot (`<rev>:.claude/x`), which Git Bash rewrites. Each refusal says in one line what to use instead. Quoted text, here-document bodies and here-string bodies are not read for the rows after the first, so a message that only mentions a pattern passes. A computer that already has the push guard gets this guard on its next `/bindwright:setup`. Each row carries its mode in the guard itself, never in a file a session could write: a row new to the guard ships in observe mode, which lets the command run and appends what it would have refused to `~/.bindwright/tool-rules/observed.jsonl`, with each run of 24 or more letters, digits and `_-+/=` that holds a digit replaced by `<token>`, and a later release makes it refuse once that log shows no false refusals. `/bindwright:doctor` reports the log per row and names any command that only mentioned a pattern. The rows above refuse from the start. Five more rows ship in observe mode, each from a rule a session kept drifting from: a re-run of only some jobs (`gh run rerun --failed` or `--job`), which can leave a required check stuck; an interactive git command (`git rebase -i`, `git add -p` and the like), which waits for keys a tool call cannot give; an inline body for `gh pr` or `gh issue` (`--body`, `-b`), which the shell can cut or change; a scratch file in `/tmp` or `C:/tmp`, which other sessions share; and `jq` in Git Bash, which has none.

- **The review guide keeps a checklist each diff triggers.** `.github/review-guide.md` gains a Checklist section: each item names a trigger the diff shows, the check to run and the PRs it came from, and both review tiers check only the items whose trigger matches, so a lesson from an earlier breakage reaches every later review without anyone remembering it. The template ships one example item to replace. The review rules now say that a finding seen on a second PR becomes an item in that same PR, or in the next one when that PR must hold only its own files (a review-workflow edit, a gate repair).

- **`/close-session` offers a monthly pruning pass.** Rules, tests and memory only ever grow, and a long rule file is where a session reads past a rule. At most once every 30 days, `/close-session` asks whether to look for what nothing uses any more: rule text that repeats another file or names something gone, tests skipped for good or failing for the same reason as another, and memory entries about files that no longer exist or that the rules already say. The first offer comes a month after the first close that runs it. It only reports, as a linter does: it lists each candidate with why and writes nothing, so what to remove, and where, stays the user's call. The date of the last pass lives in the clone's git config (`bindwright.lastPruning`), which its worktrees share and no commit carries.

### Changed

- **The testing rule allows seeded sweeps for parsers and guards.** Rule 5 of the testing rule, and list C of the test audit that checks a suite against it, kept seeded sweeps to codecs, determinism and range invariants. They now also allow one for a parser or guard that reads free-form text such as a shell command, where the spellings mix and no table can list them. The attribution guard's tests gained one: 300 runner chains per run, read by the real parser in one call, with the seed in each failure so it replays.
- **A step back near the hard stop looks wider.** The research owed before the fix of the 8th, 9th and 10th red review rounds in a row now takes at least five lookups of different solutions, compared against each other, instead of three, so the last tries before a PR has to be rebuilt search wider. The ci-watch mod's wake asks for five there and holds edits, commits and pushes until five lookups ran; `review-tiers.md` and `local-review.md` say the same.
- **The security rule covers testing your own code.** Fuzzing and proof-of-concept exploits against the code the project runs (its own parsers, sandboxes, file formats and protocols, and the libraries it bundles or installs), and taking apart content people send the project, are in scope when the test attacks a copy it starts itself or a test copy the owner runs; live services and other people's systems are not. When the assistant declines any part of this work, it says so plainly and names the part it will not do, instead of working around its safeguards.
- **Every project is offered the commit checks, not only a team's.** Setup now asks each project, solo ones included, whether to check each change on the computer before it is committed, and recommends it: lefthook (or the hook manager the repo already uses) runs the lint, the type check and, with the size check on, the size check before each commit, and the tests before each push, so commits stay fast. Where no CI runs, setup says it is the only automatic check the project gets. The size check runs with the first Python 3.8 or later it finds (`python3`, `python` or `py`). A yes installs the manager's program when it is missing (lefthook, pre-commit, or husky and simple-git-hooks through npm); a no, or a declined install, leaves the checks off. With husky, setup writes one file per git hook: `.husky/pre-commit`, `.husky/commit-msg` and `.husky/pre-push`. With the checks on, the project's deny list also refuses `git commit --no-verify`, `git push --no-verify` and each manager's off switch (`LEFTHOOK=0`, `LEFTHOOK_EXCLUDE=`, `HUSKY=0`, `SKIP=`, `SKIP_SIMPLE_GIT_HOOKS=`), the usual ways around them, even where the attribution guard is off. A project keeps its manager answer until setup runs again; an update adds the size check to the hook config it already has when the size check is on.
- **The attribution guard ships as a hook file and a folder of modules.** `no-ai-attribution.py` keeps the attribution patterns, the test for which commands name a write or a hook change, and the decision, and the new `no_ai_attribution/` folder beside it holds the shell reader, the file reader and the hook routes, so the guard stays inside the code-size limit. Setup and update write the folder with the hook, in the repo or in `~/.claude`, and removing the hook removes the folder. A hook file found without its folder refuses a command that names a write or a hook change, as the guard does without its parser, names the copy command that restores the folder from Bindwright's helper (or `git checkout` where the repo commits it), and lets every other command through. `home.py remove-hook` now refuses anything but a hook's file name.
- **Setup writes the skill-check mod's contracts.** The mod checks only skills with a contract in `~/.claude/skill-contracts.json`, and setup wrote none, so a mod turned on checked nothing until its example was copied in by hand. With the mod on in a project, setup now writes that project's contracts for `/start-session` and `/close-session`, keeping only the steps of the features the project turned on (the tracker it uses, the hand-off file, the code-research tool, a remote host), and `/bindwright:update` refreshes them when the session skills change. An existing entry for the project is replaced only on a yes. The example's steps now match the current session skills: the tracker's open items and FindWright's hit rate, in place of the dated hand-off file a project with the GitHub tracker no longer writes. Steps `/close-session` runs after a PR's checks wake the session (the tracker hand-off, `.bindwright/handoff.md`) stay out, since the mod judges a run when its first turn ends.
- **Setup shows what each mod gains and costs.** Before asking which mods to turn on, for the computer or for one project, setup now says for each one what turning it on gets, what it costs (a hold, a wait, a few tokens, a row above the prompt) and what leaving it off gives up, so the choice is made knowing both sides. The mods README holds the same table.
- **The 10th red round in a row drops the PR for a rebuild.** The review rules now make the 10th red round the hard stop: the PR is closed without merging and the change is rebuilt from its base branch in a new PR, with that round's findings fixed in the rebuild, and the new PR starts its own count. The ci-watch mod's wake at that round says so, `/ci-watch rounds` names it, and the session's `git commit` and `git push` are refused until the PR is closed. The research step backs at the 3rd, the 5th and every red round from the 6th stay as they were.

- **The review counts tell rebuilds and dropped PRs apart.** A rebuild of a PR closed at the review rules' hard stop carries a `Rebuilds #<old number>` line in its body, and a PR closed unmerged for good carries `dropped: no fix` or `dropped: not needed`; the review rules and the ci-watch mod's hard-stop wake say so. The anonymous review counts, for projects that share them, now add the merged rebuilds by how many red rounds they took and the PRs dropped in each window by their label.

### Fixed

- **Setup puts back a guard whose entry is gone or whose Python was removed.** Setup counted the push guard, the attribution guard and the session-title hook as installed whenever their file was in `~/.claude/hooks/`. After the way out for a removed Python (deleting the guard's entry from `~/.claude/settings.json`), the file stayed, so the next `/bindwright:setup` installed nothing and the guard stayed off without a word. A hook extra now counts as installed only while an entry in `~/.claude/settings.json` runs its file with a program this computer has; otherwise setup installs it again with the Python it finds, and `/bindwright:doctor` lists it as missing.
- **A step back holds only the red PR's work.** When a watched PR's red rounds call for research, ci-watch held every edit, commit and push in the session, so a green PR on another branch waited on the red one. It now lets through work it can see is not the red PR's: an edit in a folder, or a plain `git commit` or `git push` from the Bash tool in the shell's folder, when that folder is on another branch and its history holds none of the red PR's commits, so a renamed branch or a fork's checkout of the PR still waits. Plain means steps joined by `&&`, `;` or new lines, each a `git commit` or `git push` with no folder of its own, made of bare path words and whole quoted words with nothing inside that expands or escapes; a push takes only `-q`, `-u`, `-v` and plain names. A push also lifts only when no local branch holds the red PR's work, no remote of its folder has a mirror or push setting, submodules are not pushed with it, and `push.default` is `simple`, `current`, `nothing` or unset. Branch names compare without case. Anything else still waits, as before: a `cd` or `git -C`, a PowerShell command, a command that names the red PR's branch, a shallow clone, an answer from git that is not a clear no, a branch switch, a subshell or group, an expansion, an escape or comment, other git options, a refspec with a colon or a pattern, or an `env` or `GIT_DIR` prefix.
- **The attribution guard reads a body file named inside a brace.** Bash expands a brace of plain text before it runs the command, so `git commit {-F,msg.txt}` runs `git commit -F msg.txt`, but the guard took the brace for text built at run time and never read the file. The helper's bash parser now also gives the words bash makes of such a brace, dropping the empty ones bash drops, and the guard checks the command both ways: as written, as before, since a shell that does not expand braces (dash, `set +B`) runs it that way, and as bash expands it, so the file is read and `{-n,-m} x` counts as `-n -m x`. A second reading only adds checks, so nothing the guard refused before passes now. A brace that holds a variable, a file pattern, a `$` or a backtick (`{$,x}HOME` becomes `$HOME`, which bash expands again), a letter range across the cases (`{Z..a}` makes `[` and `\`, which bash reads again), or that would make more than 256 words, gets no second reading. A file flag held in a variable (`git commit $F`, with `F="-F msg.txt"`) still passes unread, as the guard's notes now say: refusing every variable in a write would refuse ordinary commands such as `git tag v1.2.0 $SHA`.
- **The attribution guard follows more folder changes.** A `cd` behind `builtin` or `command` (`command -p` too, but not `command -v`, which only prints) and `env -C <dir>` or `--chdir` now move where a relative body file is read, so `env -C sub git commit -F msg.txt` reads `sub/msg.txt`. `git commit -t <file>`, the short form of `--template`, is read as a body file too; on `checkout`, `branch` and `switch`, where `-t` means track, it is not. So is a file after `-F` at the end of a short cluster (`git commit -aF msg.txt`, `-aFmsg.txt`). A `cd` that a loop or a function runs again now moves on from the folder its last run reached, so `for i in 1 2; do cd sub; done; git commit -F msg.txt` reads `sub/sub/msg.txt`.
- **The attribution guard reads a command a shell runs from a string.** `bash -c '...'`, `sh -c`, `pwsh -Command` and Windows PowerShell's plain command string were passed unread, so `bash -c 'git commit --no-verify -m x'` skipped every check. Each argument of a POSIX shell that names a git or GitHub write is now parsed and checked like the command itself, up to three shells deep, whatever options come before it; one built at run time, or nested deeper, is refused. A nested `pwsh` or `powershell` whose text names such a write is refused, since PowerShell joins its arguments into a script the guard cannot rebuild; run git directly instead. A script block passed to it after options alone (`pwsh -NoProfile -Command { ... }`) is read with the rest of the command, and the words after a `.ps1` file it runs are that script's parameters.
- **The attribution guard refuses a git call whose subcommand is built at run time.** `git "${args[@]}"`, `git "$@"` (in a function too) and PowerShell's `git @args` give git its subcommand and options from a list the guard cannot read, so a commit inside one passed unchecked. A git call whose subcommand place holds such a word, with no literal word other than an option written right after it (`git "$@" -m x` and `git "$@" -sm x` included), is now refused with a note to write the subcommand out, however git is spelled (`git.exe`, `g'i't`, after `sudo`, `env`, `timeout` or another common runner, behind options and redirections, or with the list in an option's value as in `git -C "$@"` or `git --namespace="$@"`; a git behind any other program, such as `flock f git "$@"`, and one behind a redirection holding `&`, such as `git 2>&1 "$@"`, are not read). A call with a literal word right after it (`git $OPTS commit`, `git log "$range"`, `git config "$@" user.name x`, and also a pathspec such as `git "$@" .`) is read as before, and so is one where only git's own options stand between an option's list and a subcommand written out (`git -C $d --no-pager log`, `git -C "$@" -c x=y commit`), which git reads before the subcommand, and so is a command that only names git as an argument (`grep git "$file"`, `cp -r "$src/.git" "$dst"`).
- **The review trial starts no judge where every review failed.** When a usage limit or a crash stopped every review of a pull request, `/bindwright:review-trial` still started its judges on it, the costliest calls of the run, to score nothing. A pull request with no review now gets no judge, and a run where every review failed stops before judging and says why.
- **The tool-rules guard reads every PowerShell here-string.** PowerShell takes blanks after `@'` or `@"` and an empty body (`@'` with the closing `'@` on the next line), but the guard read neither as a here-string: a script with a backslash piped to `python -` from a header with a trailing space ran unchecked, and after an empty here-string the guard read up to a later `'@`, so a command between them passed unread. Both now read as PowerShell's own parser reads them.
- **The commit-message check accepts a breaking change.** The commit-message check of lefthook, pre-commit, simple-git-hooks and husky refused `feat!: ...` and `fix(scope)!: ...`, the marker Conventional Commits uses for a breaking change, so a project with the checks on could not mark one. It now takes the `!` after the type or scope.

### Security

- **Long commands no longer run the guards out of time.** Random and hostile commands fed to every guard made none of them throw, but several patterns took time that grew with the square or the cube of a command's length: the attribution guard's tests for a GitHub write (`gh pr ... create`) and a hook change (`git config ... hook`), its attribution phrases after "made by" or "ai" and a co-author trailer followed by a long run of blanks, the version check's first pass for a release command, and the tool-rules guard's reading of PowerShell here-strings, its masking of tokens in the observe log, its blanking of shell arithmetic in a here-document, and its checks for a flag after `gh pr merge`, `gh run rerun`, an interactive git command, `gh pr create` or `git show`. A 2 KB line of repeated `gh pr` took 5 s and a 20 KB one more than a minute, past the hook's 10 or 30 s limit, so the command was refused, and on a CLI older than 2.1.295 it would have run unchecked. Each now takes time in step with the command's length and gives the same answers (compared on 20,000 random commands), and those 20 KB inputs take under 20 ms. The PowerShell quote scan keeps its reading: it now tries a here-string opener only while a line that may close it follows.
- **The push guard refuses a command its own check fails on.** An error inside the check let the push through; it now exits as a crash does, which the hook entry's `onFailure: block` refuses.

## [v5.3.1] — 2026-11-15

v5.3.1 stops the layout check from counting toward locking your Windows account.

### Fixed

- **The layout check no longer counts toward locking your Windows account.** On Windows, Chrome and Edge started with a new profile check whether the account's password is blank by signing in with an empty one, and Windows logs that as a failed sign-in. The layout check starts the browser with a new profile on every run, so each run cost one failed sign-in, and ten in ten minutes lock the account under Windows' default policy. Each new profile now carries the answer the browser caches, so it skips the check: a run makes no failed sign-in.

## [v5.3.0] — 2026-11-15

v5.3.0 lets the tasks mod bring its own task tools where Claude Code offers none.

### Added

- **The tasks mod brings its own task tools where Claude Code offers none.** Some builds and models hide `TaskCreate` and the other task tools even with `CLAUDE_CODE_ENABLE_TODO_TOOLS` set, and the tasks mod answers those tools, so it did nothing there. When a session has no `TaskCreate`, the mod now registers its own `mcp__tasks__taskmod_create`, `mcp__tasks__taskmod_update`, `mcp__tasks__taskmod_list` and `mcp__tasks__taskmod_get`, answered from the same list, and its prompts and the task-tracking rule name them; where the built-in tools are there it adds none.

## [v5.2.1] — 2026-11-15

v5.2.1 turns on the task tools the tasks mod answers when it is installed.

### Fixed

- **Installing the tasks mod turns on the task tools it answers.** Claude Code hides its task tools on current models unless `CLAUDE_CODE_ENABLE_TODO_TOOLS` is set, and the tasks mod answers those tools, so without the setting it did nothing. Installing the mod now sets it, and the mods question says so first. Where an earlier setup installed the mod, `/bindwright:update` names the line to add. Removing the mod leaves it, since it only turns on Claude Code's own task tools.

## [v5.2.0] — 2026-11-15

v5.2.0 offers to move an old hand-off file into issues, makes the reply style sound more like a person, and stacks the mod rows in one fixed order.

### Added

- **`/bindwright:update` offers to move an old hand-off file into issues.** In a project whose work state lives in GitHub issues, an update that finds an old `*-CONTEXT_*.md` hand-off file at the repo root says `/start-session` no longer reads it, offers to turn its open items (and any in a `ROADMAP.md`) into issues one at a time, as setup does, then offers to delete the hand-off file. Until now only running setup again offered this.

### Changed

- **The reply style sounds more like a person.** Straight Talk now asks for varied sentences and a colleague's reactions instead of the same report skeleton every reply, and matches the user's register down to swearing: an occasional one where a person would use it, only when the user swears too, never at anyone. It also writes for a reader who loses the thread easily, since that reads well for everyone, and bans bold labels in ordinary explanations. A copy already installed stays as it is, since it may hold your own edits: to take the new text, copy `_core/global-template/output-styles/straight-talk.md` from the Bindwright repository over `~/.claude/output-styles/straight-talk.md`, then start a new session.
- **The find skill names FindWright's fit.** From FindWright 2.0.0 a project's symbols come only from the rules in `.findwright/config.json`, so `/find` says to run `/findwright:fit` when `coverage` shows files the work searches with no symbol.
- **Mod rows stack in one fixed order.** Setup lists the mods in the order their rows should stack above the prompt, whatever order they are picked in: the PC queue on top, then runners, the usage pause, CI, tasks, the session row, and the budgets row last, right above the prompt, since it is read most. A mod of your own keeps its place. An existing list is not reordered: to get the order, list the folders in `env.CLAUDE_CODE_PLUGIN_DIRS` of `~/.claude/settings.json` as `shared-pc`, `runners`, `usage-guard`, `ci-watch`, `tasks`, `session-info`, `session-facts`, `compact-handoff`, `skill-check`, `mods`, then restart Claude Code.

### Fixed

- **Near the compaction, a session with nothing on its task list lists its next steps instead of stopping.** The tasks mod refuses a turn's end near the compaction only while a task on the list needs no one; with an empty list it sends one prompt to carry on, and a turn that ended again after it sat idle. That prompt now asks the session to put each step it announced on the task list and start the first, so the refusal and the keep-going prompts hold the turn open until they are done.
- **A review gate waiting for a deep review says how to restart one.** Since v5.1.0 the `Review gate` check stays in progress while the deep review a blocked routine review asked for runs. When that deep run never starts or dies before writing its verdict (its access check fails, its runner is lost), nothing settles the check. Each waiting state's summary now ends with the way out: if no deep run is alive, ask again with a comment starting with `@claude review this PR`.
- **The attribution guard refuses a malformed parser reply instead of crashing.** A reply whose run-time words lacked the field saying whether they can expand to nothing, whose commands were not lists, or whose words were neither text nor a run-time word made the guard fail on the git call it read, and a crashed hook lets the call through. Such a reply now refuses the call: as a helper older than the guard when a run-time word lacks a field, as a broken helper otherwise.
- **CI reviews can run plain git reads again.** The review jobs load the project's hooks, and since v5.0.0 the attribution guard refuses every command its text names when it has no parser, so reviewers lost reads such as `git log --grep=merge` and `git tag`. Both review workflows now install the helper release pinned in `.bindwright/helper.json` on the PR's base, checked against its SHA-256, so the guard reads commands there as it does on your computer. Setup and `/bindwright:update` write that pin; without one on the base, the reviews run as before.

## [v5.1.0] — 2026-11-14

v5.1.0 makes the review gate wait for the deep review a blocked routine review asked for.

### Changed

- **The review gate waits for the deep review a blocked routine review asked for.** When the routine review blocks and calls for a deep review, the `Review gate` check stays in progress ("Blocked by the routine review; deep review in progress") until the deep verdict lands, then fails. A CI watcher now wakes once with both verdicts, so every finding is fixed in one round instead of two.
- **The tasks mod keeps a turn going near the compaction.** When the context is close to the auto-compaction point, a task on the list needs no one and nothing else will wake the session, the mod refuses the turn's end once, so the work goes on instead of stopping on a step the turn announced. A turn that still ends gets the usual prompt to carry on; to stop on purpose, put the open tasks on hold.

## [v5.0.1] — 2026-11-14

v5.0.1 fixes three ways the attribution guard misread a command.

### Fixed

- **The attribution guard reads the literal text after a word's run-time part again.** A hook setting or a bypass letter written next to a variable (`git config "$SECTION.hooksPath" /x`, `git -c "$S.hooksPath=/x" commit`, `git commit -${Q}n`) passed in v5.0.0 and is refused again: the helper's parser now reports each run-time word's text with a mark for each part built at run time, and the guard reads that.
- **A declaration with a run-time value no longer makes the command unreadable.** `export "PATH=$HOME/bin:$PATH" && git push` (or `local "x=$1"`) was refused as unreadable in v5.0.0; its name is in the word's literal start, so the guard now reads it. A name built at run time (`export "$KV"`) still cannot be read.
- **A PowerShell cmdlet's parameter is no longer read as a body file.** In a command that also wrote to GitHub, `Stop-Process -Force`, `Start-Process -FilePath` or `Get-Date -Format` was read as git's `-F` with a file named `orce`, `ilePath` or `ormat`, and refused. A native program (`curl.exe -Fbody=@file`) is still read as before.

## [v5.0.0] — 2026-11-14

v5.0.0 moves FindWright into a plugin of its own, reads Bash commands with a real parser, installs Bindwright from the wrights marketplace, and needs Node 18 or later for the attribution guard.

### Breaking

- **FindWright is a plugin of its own.** Bindwright no longer carries a copy of FindWright or writes its `findwright-first.py` hook. With FindWright as the code-search tool, setup installs the FindWright plugin from the `wrights` marketplace (`starfoxcom/wrights`) and takes out the old hook; then restart Claude Code and run `/findwright:setup`, which installs its helper and meaning model, registers its server, offers its own search hook and fits the index. On a computer that used the old copy, run `/bindwright:update` (or any `/bindwright:setup`): it takes out the old hook and server, which point at files that are gone, and installs the plugin; then restart and run `/findwright:setup`. `/close-session` reads the hit rate from FindWright's own helper.
- **The attribution guard needs Node 18 or later and Bindwright's helper**. It reads every command it guards with the helper's parser and no longer falls back to a text read. On a computer without Node or the helper, or with a helper older than the guard, every git and GitHub write it reads is refused, with a reason that names the fix: install Node, then run `/bindwright:update`. A command the parser cannot read (an array built at run time, PowerShell's `--%`, syntax the parser rejects) is refused with a reason that asks for plain commands. A program built at run time (`$GIT`, `"$S/bin/x.exe"`) is read like any other command: every file flag it names is read, and git's own flags too when its text names git. **Act on it:** install Node 18 or later on a Python-only computer, then run `/bindwright:update`.

### Added

- **Setup and the doctor flag tools behind on releases.** They read the newest release of Node on your line (and whether your line still gets security fixes), Git for Windows, the GitHub CLI, uv and the Claude Code CLI, put a security release first, and offer the upgrade command where one surely applies (else they say how to update) on a yes. Only the tools on this computer are checked, and nothing about you or the repo is sent.
- **The attribution guard refuses the routes past git's own hooks**. For a git program, a wrapped one (`env`, `sudo`) and a word built at run time that names git (`$GIT`) included: `--no-verify` and `-n` on `commit` or `am` (`--no-verify` on `merge`, `push` and `rebase` too), setting or unsetting `core.hooksPath` or a `hook.` setting (`git config`, `-c`, `--config-env`), `--trailer`, a commit that reuses another commit's message (`-C`, `-c`, `--reuse-message`, `--reedit-message`), and turning lefthook off (`LEFTHOOK=0` or `false` set by the command, through `export`, `env` or PowerShell's `$env:`, or `lefthook uninstall`). Options are read as git reads them, bundled (`-nm x`) or shortened (`--no-veri`), with each option's value skipped, so a message that names one passes, and each keeps git's own meaning: `-n` on `merge`, `push` or `tag` is not a bypass, and reading `core.hooksPath` passes. The helper's parser now reports the variables a command sets.

### Changed

- **Bash commands are read by mvdan.cc/sh, the parser shfmt uses**, built into the helper as WebAssembly (`helper/parsers/shell-words-bash.wasm`, rebuilt byte for byte from `tools/shell-words-bash`), in place of tree-sitter's bash grammar. It reads what that grammar misread: a here-doc with a redirect or another command on its first line, two here-docs on one line, and a redirect between a command's words. PowerShell is still read with tree-sitter.
- **Bindwright installs from the wrights marketplace.** `/plugin install bindwright --marketplace starfoxcom/wrights` installs it from `starfoxcom/wrights`, which lists Bindwright and FindWright side by side, each pinned to its own release zip by SHA-256. An install from Bindwright's own marketplace keeps updating from it for now.
- **The plugin handles no credential, so the directory has nothing to hold.** `/bindwright:local-runners` no longer fetches a runner's registration code: the user runs the registration in their own terminal, and `config.sh` asks them for the code GitHub shows on the repo's runner page. Taking a runner off works the same way. Setup's helper download names the home folder as a placeholder instead of an environment variable. The pack's directory check now refuses any line that names an environment variable or a credential word beside a network call, the pattern the directory's policy scan holds for a reviewer, and reads skill frontmatter only in the form `key: text` or `key: "JSON string"`.
- **Session titles follow the work after a compaction or a resume.** The session-title hook now names the purpose the session wrote earlier and asks for a rewrite if the work has moved on, so a long session's title no longer sticks to its first task. A title a hook sets still shows only locally: Claude Code does not pass it to the Remote Control name on the phone or the web, where `/rename` or a name given at launch is the way.
- **Near the compaction, a turn's end gets a nudge to carry on.** When a turn ends with the context at 75% of the auto-compaction point or more, nothing pending to wake the session and no workable task on the list, the tasks mod sends one prompt to go on with the step the turn announced, since the compaction carries the context across. A second turn end with nothing changed gets no more.
- **A step back holds the fix until three options are researched.** When a watched PR's red rounds reach a step back (the 3rd in a row, the 5th, and every one from the 6th, with no last one), the ci-watch mod refuses the session's file edits, `git commit` and `git push` until three web lookups on different topics (WebSearch, WebFetch or the web-fetch agent) have run after that red wake, and asks for the three to be compared before the fix. A green round ends it, subagents and closed PRs are not held, and `/ci-watch stop` lifts the hold where web tools cannot run. The review rules now ask for three compared options too.
- **Setup cleans up any earlier code-search tool, not one named tool.** When FindWright is picked, `/bindwright:setup` asks whether an earlier code-search tool is still set up, shows the search hooks and servers that may belong to one, and offers to take out the one the user names, whatever the tool, and `/bindwright:remove` leaves any such program installed. A project whose saved answers name a tool setup no longer offers keeps working as a custom tool.
- **A feature that needs a tool either gets it or stays off.** Setup checks the programs the size check, the mods and FindWright need (Python; Node and a newer CLI; a newer Node) once its helper is ready and before it asks anything, for the features that can still be on in the run. A yes installs it and asks for a restart before anything is saved; a no turns those features off and skips their questions, and a no for a computer choice stays until `/bindwright:setup global` changes it, instead of writing a check that fails on every run or quietly using the built-in search. Lizard, the size check's Python tool, installs in the same run when the size check is picked.

### Fixed

- `/close-session`'s count of code searches counts four kinds of repo search it left out, which made the hit rate look better than it was: a `git grep` with an exclude pathspec (`':!*.md'`, `:(exclude)`), a search naming a code folder beside a wildcard (`grep -rn foo *.md engine/`), a search after Bash's `cd "~/..."`, whose quoted `~` Bash leaves as a folder name (a PowerShell cmdlet still reads it as home), and an `rg` naming a code file beside a docs filter, since ripgrep searches a named file whatever `-t` or `-g` says. A wildcard is judged by its name, never expanded, and one with no extension (`docs/*`) by its folder, so `grep -rn foo docs/*` reads only docs and is not counted.
- `/bindwright:update` says how to land an update that adds the deep review's pin lookup and new action pins together: the deep review on that PR runs the base branch's workflow, which cannot check them yet, so the new pins go back to their tags and land in a second PR.
- The anonymous review counts and the once-a-day notice save their state files on Windows even while another process has the file open: the swap is retried for up to half a second instead of failing, and two writers never share a temporary file.
- **A plan limit that resets early ends its pause.** After a banked or early reset, the usage-guard mod's pause, active or cancelled, held until the old reset time, so the tasks mod's keep-going prompt stayed silent all that while. A pause now ends as soon as every limit it paused for reads under the wrap-up line in a new window: an active one resumes each paused session at its next minute check, and a cancelled one stays cancelled and stops holding without resuming them.
- FindWright, and `/close-session`'s hit rate, ask for Node 22.16 or later on the 22 line, or 24 or later, which its full-text index needs; Node 22.13 to 22.15 used to count as enough and then failed to build the index.
- **A new repo's first setup PR can merge.** It used to target `develop` and could never pass the review gate: the gate's files and the review workflow were not on the default branch yet, and `setup-review-gate.sh` had already required the gate there. The script now creates and repairs no ruleset while the default branch lacks `.github/scripts/review_gate.py`, stops on a read that fails for any other reason than "not found", and names a ruleset that already requires the gate. `review-tiers.md` § "The first setup PR" says the PR targets the default branch, merges on two local reviews, then cascades into `develop` before the branch rules go on, and setup's finish points to it.
- The layout check waits up to 90 s, not 30 s, for the browser's first start, which a fresh CI runner can take over 30 s for; the wait still ends as soon as the browser is listening (#847).
- The pack's directory check refuses a skill whose first line starts with `---` but is not exactly `---` (a BOM before it, or any whitespace, lone CR or Unicode space after it), which it used to skip (#847).
- The review workflows bring Node 22.23.5, a security release, instead of 22.23.4, on a self-hosted Linux runner without its own Node; the download is still checked against pinned SHA-256 sums.

## [v4.0.0] — 2026-11-12

v4.0.0 has the attribution guard read commands with a real shell parser and renames `/bindwright:runners` to `/bindwright:local-runners`.

### Breaking

- **The attribution guard reads commands with a real shell parser** (#821). Bindwright's helper now carries tree-sitter's bash and PowerShell grammars (`helper/parsers/`, copied unchanged with their versions and checksums), and the guard reads each command's body flags as the shell reads them: every command's, a wrapper's (`env`, `sudo`, `xargs`) included, except a text tool's (`awk -F,`, `cut -d@`, `grep -F word`), git's in a read such as `git log -F` (any other subcommand, an alias included, is read as a write) and gh's `--template`. Quoted text, here-docs and the value of `-m`, `--body` or `--title` are text, not flags, so the hand-rolled quote and stage scan, which nested quotes, PowerShell's `--%` and typographic quotes could mislead into skipping a real body file, is gone. A relative body file is read in the start folder and in every folder a `cd`, `pushd`, `Set-Location` or `git -C` in the command names, each reached from the folders named before it, since a `cd` may run in a child shell or fail. One after a folder change the guard cannot place (`cd -`, a target built at run time, a folder this computer cannot find) is refused, and so is a body file named by text built at run time (`"$HOME/body.md"`). A command the parser is unsure of (a program built at run time such as `$GIT`, a bash array, the text after PowerShell's `--%`, syntax it cannot read) gets the strict read described next, so flag-like text in its message (`$GIT commit -m "--file=x"`) is refused there too. **Act on it:** the parser runs on Node 18 or later. Without Node, or before `/bindwright:update` installs the new helper, the guard uses the strict read: every file flag in the command text, a text tool's and one inside quoted text or a here-doc included, so `git tag --list | awk -F.` is refused there, and a relative body file after any `cd`, `pushd`, `Set-Location` or `git -C` is refused, so name body files by absolute path there. Install Node 18 or later on a Python-only computer.
- **`/bindwright:runners` is now `/bindwright:local-runners`** (#831). The skill's bare name took `/runners` from the runners mod, so the CLI refused the mod's own command at session start and its row never showed. **Act on it:** type `/bindwright:local-runners` to set up local CI runners; `/runners` is the mod's command again.

### Changed

- **The step back comes sooner each time a PR stays red.** The review rules and the ci-watch mod ask for research and a simpler design after 3 red rounds in a row, then after 2 more, then after every red round from the 6th, instead of every 3rd round. `/ci-watch rounds` shows when the next one is due.

### Fixed

- The deep review's pin lookup verifies a pin only when nothing but a comment follows the commit id and no part of the action's path is `.` or `..`, so `o/r@<id> x` and `o/r/../x@<id>` are no longer reported as verified.
- The deep review's brief puts the request that asked for it last, after the pin lookups and the review guide's pointer, and the prompt says everything after the request line is the request's own text, so a request that imitates a lookup's "verified" line cannot pass a pin as looked up.
- The weekly pin check lists an action whose commit id has text glued after it (`o/r@<id>#x`), since YAML reads that as one ref that is not the commit.

## [v3.6.0] — 2026-11-12

v3.6.0 sizes releases by a written rule, has the deep review look up each new action pin on GitHub, and lists the project's files that still name its old Bindwright version.

### Added

- `/bindwright:update` lists the project's own files that still name the Bindwright version it was bound with, when it moves to a newer one; it never edits them (#814).
- **Every project's `git.md` says how to size a release.** A new `## Versioning` section: a major when users must act or something they use stops working, a minor for features and kept-working default changes, a patch for fixes only; a release tool that sets the version is fed, never bypassed; otherwise every version file is bumped together and the tag follows the existing style. `/bindwright:update` brings it to existing projects (#805).
- **Bindwright sizes its own releases by a written rule.** `CONTRIBUTING.md` § Versioning: a change a user must act on goes under `### Breaking` and makes a major, features and kept-working default changes a minor, fixes only a patch. Release prep reads every entry against it first, and a test checks each release from v3.5.0 on (#805).
- **The deep review gets each new action pin looked up on GitHub** (#819). Its reviewer's tools cannot reach other repos, so a PR that pinned actions by commit was blocked on provenance it could not check, with no defect found. The deep review workflow now looks up the release tags each added pin's comment names (`# v6 (v6.1.0)`) and puts which of them point to the pinned commit in the reviewer's brief, using the base branch's `pin_check.py added`. A failed lookup leaves the result out and never fails the review.

### Fixed

- `review-tiers.md`'s gate recovery restores the PR's own base branch with `setup-review-gate.sh --branch <base>`; the script's defaults (the default branch and `develop`) left out `main` where `develop` is the default branch.
- The attribution guard reads an escaped quote outside quotes as a literal, so the shell's apostrophe idiom (`'it'\''s done'`) no longer throws its quote pairing out of step and makes a later `--body-file` look like quoted text, and a `$'...'` string reads its backslash escapes the way bash does; every release through v3.5.0 skipped that file (#816).
- `/close-session` and `review-tiers.md` merge once every check has settled and the required ones pass, not as soon as the required ones do (#814).
- `/bindwright:update` makes sure `.gitignore` lists `.claude/settings.local.json`, the personal file that holds the allow list and each person's own switches, and offers `git rm --cached` when a repo has it committed, warning that every other clone loses its copy when it pulls that commit. Setup already did the first; a repo set up before it, or one whose `.gitignore` lost the line, could commit the file with everything added to it (#809).
- The deep review's first API call, which reads the PR's head and base commits, tries three times and takes only two commit ids as an answer, so one bad reply from GitHub no longer ends the review.

## [v3.5.0] — 2026-11-12

v3.5.0 pins every workflow action to a commit, makes the attribution guard stop refusing ordinary commands, reads a repo's default branch at setup, and fixes how the session-close search count reads a command.

v3.3.0 should have been a major release: it renamed `/session-start` and `/session-close` without keeping the old names, replaced tokensave with FindWright, and removed the `architecture-graph` template. `/bindwright:update` moves a project across, but anything outside the project that typed or named the old commands needs the new ones. Releases from here on follow a written versioning rule (#805).

### Changed

- **Every workflow action is pinned to a commit** (#800, #801). The templates and the live workflows name each action by its commit, with the release in a comment, so a moved tag can never change what a run executes. The weekly pin check also lists any action a workflow uses by a tag or branch, a `docker://` image without a digest included, and keeps its issue open until every one is pinned.
- **A trunk-based project's review runs on `main` alone** (#801). The review workflow's branch list no longer names a development branch the project does not have.
- **The merge waits on every required check** (#803). `review-tiers.md` and `/close-session` merge once the `Review gate` is 🟢 and every other check the branch requires passes, not on the gate alone. The gate-recovery steps name each older check a project may require (`Evaluate review outcome`, and `Claude On-Demand` under `checks: two`), and put each back with the setup script's `--require`, confirmed with the same flags. A PR whose base branch changed starts no checks: the rule says to push a commit or close and reopen it.

### Fixed

- **The attribution guard reads every message file of a write and refuses nothing else** (#798). A file flag in a text tool's own stage (`awk -F`, `grep -F`, `sort`) is no longer read as a message file, while a flag on a continued line, after a `case` branch, inside backticks or after a `$( … )` group is read as before, and `git commit-tree` stays a write. `--field`, and a quoted `key=@"path with a space"`, are read too.
- **Setup reads the repo's default branch** (#799). When GitHub's default branch is `develop`, the rules say so (`"devIsDefault": true`); with a setup code it says when the code and the repo disagree.
- **`/start-session` and `/close-session` spell out the merge-in and cascade steps** (#799) instead of pointing at `git.md` sections an adopted project may not have. `/close-session` stages the session's files by name and leaves a file it did not change out of the commit, naming it in the last message.
- **The first offline close keeps `.bindwright/pending-tracker.md` out of every commit** (#799), as it does for the hand-off file.
- A slow mod test no longer fails the Windows runner at the default 5 s (#804).
- **The close-session search count judges a search by what it reads.** `research-adherence.py` takes a search's file filters (globs, types, `-Include`) when it has any, otherwise only the files and folders it names that exist on disk, and a folder by the files git tracks in it. A command with an option the script does not know is read as unsure and counts unless it runs outside the repo and names nothing inside it. Before, it scanned the whole command for doc words, so a pattern such as `"mod.json"`, an option value, a redirect or a comment could be read as a path or a doc, a negated glob (`!*.md`) as a doc search, and `docs/` as code; each left searches out of the count or counted docs as code (#791, #796).
- `/close-session` states the three status-update triggers itself, since a project's `tracker.md` may defer them to another file, and runs an extra close step marked *after the hand-off* last, so a board check or a public mirror reads the session's final state. `clean-code.md`'s issue-link exception names the issue's title where a project check bans issue numbers in code (#791).

## [v3.4.0] — 2026-11-11

v3.4.0 has a PR stop to rethink after 3 red review rounds instead of 6, and fixes the repo links in a bound README and issue form.

### Changed

- **A PR stops to rethink after 3 red review rounds, not 6.** `review-tiers.md` and `local-review.md` tell the session to research how others solved the problem and simplify after 3 red rounds in a row, and again at every 3rd, so a stuck PR changes course much sooner. The `ci-watch` mod asks for that step back on the same rounds (3, 6, 9, and so on). The review counts mark a PR as stalled at 3 red rounds, and the counter accepts them from 3 rounds per stalled PR; the page reads "took 3 rounds or more", and fixed PRs "1 or 2 rounds". Counts sent before this release used 6, so the page's stalled share grows as projects update. `/bindwright:update` brings the rule to existing projects.

### Fixed

- The bound README's clone command and the issue form's discussions link use the repo URL whole, as setup saves it; they read `https://github.com/https://github.com/...` before. A project with GitHub Actions but no AI review no longer gets a `git.md` pointer to `review-tiers.md`, a file it does not have (#788).

## [v3.3.1] — 2026-11-11

v3.3.1 fixes how `/bindwright:update` treats a project that owns a session skill under its old name.

### Fixed

- A project that lists `.claude/skills/session-close/SKILL.md` or `.claude/skills/session-start/SKILL.md` in `.bindwright/owned` keeps only its own copy, and the update keeps that file's base under the old name. Once the project removes the line, the next update moves its copy to the new name, edits included. The same holds when the claim covers both names, such as a `.claude/skills/` line. In v3.3.0 the update recorded the new name as written, so after the line was removed it reported the skill as deleted and never added it. A project that already ran v3.3.0's update with such a line runs one v3.3.1 update with the line still in place before removing it; the new skill is then added next to its own copy under the old name, which it moves or deletes by hand. A project that already removed the line under v3.3.0 sees the skill reported as deleted: copying its old skill file to the new name brings it back under the update.

## [v3.3.0] — 2026-11-11

v3.3.0 replaces tokensave with FindWright, an adaptive code index that ships inside the helper, lets per-project mods be switched off in one project, and renames the session skills to `/start-session` and `/close-session`.

### Added

- **Mods can be turned off for one project, and setup has a project part of its own** (#767). `ci-watch`, `tasks` and `skill-check` can be switched off in a single project while every other project keeps them: a project with no CI checks has nothing for `ci-watch` to watch. The switch is the CLI's own `enabledPlugins` setting in the project's personal `.claude/settings.local.json`; the other seven mods act for the whole computer and stay computer choices. A first `/bindwright:setup` now asks the computer choices, then offers to set up the current project. The new `/bindwright:setup project` asks the project questions plus which per-project mods run there, with `ci-watch` off by default where the project has no GitHub CI, and `/bindwright:join` asks the same. `/mods` marks the mods the current project turned off.
- **Setup suggests the merge for files a repo already has** (#661). A new engine command, `--propose-merge`, compares each staged file with the repo's copy and prints a suggestion without changing anything: for JSON settings the permission lists unioned, missing hooks appended and every clashing key listed with both values; for Markdown the sections to add, the ones that differ and the ones only the repo has. Setup's merge step, and `/bindwright:update` for files it has no earlier version of, read that suggestion against the repo, recommend a choice for each clash and save only after a yes.
- **`/bindwright:review-trial` compares models for the repo's AI review on its own history** (#732). It builds the cases from merged pull requests the review gate commented on, offers only the models the user's plan includes (a Fable candidate on Pro only after a yes, since it bills credits), shows how many reviews and judge runs it will start before anything runs, and recommends whether to change `.github/review-gate.yml`. A light run (4 pull requests, one round, one judge) is the default; the full best-of-three with two judges is an option.
- **The `runners` row flags data growth** (#728). It adds `+X GB in a week` when the data inside a WSL runner's disk grew by 5 GB or more over the last full week, which the gap-only `compact` hint missed. `/bindwright:runners` scopes its log pruning to each job's own runner, offers to prune the review jobs' package cache and old CLI versions in the runner account's home, and says how to register a runner again after the repo is renamed.
- **Session start says when the review counts are on but not going out** (#741). The notice names a repo whose last counts send failed, and when the helper is missing on a computer that turned the counts on, `/start-session` says so and points at `/bindwright:setup`, instead of skipping its check without a word.
- **The `runners` row says when a Start press failed** (#755). A Start command that cannot launch, exits non-zero or runs past its 30 seconds shows `start failed` on the row until the runners come up, instead of the row waiting on runners that never start.

### Changed

- **FindWright replaces tokensave as setup's code-search tool.** FindWright ships inside the helper, so nothing extra is installed: it indexes every file a project tracks (code, Markdown, config, templates), answers plain-English questions, names and regex searches, and keeps its index current on every call. Its meaning search uses a 32 MB static code model, downloaded once and checked against a pinned SHA-256, with no inference runtime. It needs Node 22.13 or later. A project whose saved answers name tokensave keeps working as a custom tool until it picks FindWright, and setup offers to take tokensave's hook and server out. A setup code from the page that names tokensave is refused, like codes naming earlier removed tools: make a new one.
- **The session skills are `/start-session` and `/close-session`** (#774). With the verb first, `/st` and `/cl` complete them; the shared `session-` prefix needed nearly the whole name. `/bindwright:update` moves a project's two skill files to the new names with its own edits merged in, and reports them under `renamed`. `usage-guard` still runs `/session-close` in a project not updated yet, and its notices name both commands. A `skill-contracts.json` made from the old example names the skills by their old names, so rename its two keys.
- **`/bindwright:review-trial` and `/bindwright:runners` run only when typed** (#765). The first spends model time and the second installs software, so neither starts unless the user asks, and their descriptions no longer sit in every session's context. `/bindwright:doctor` and `/bindwright:report` can still be started by the session when something breaks.
- **The guard hooks block a command when they crash or time out** (#679). The attribution and push guards set Claude Code's `onFailure: block` (CLI 2.1.295+): a guard that crashes, times out or exits with a code other than 0 or 2 blocks the command instead of letting it through. A repo whose setup was removed or half-installed (no launcher, hook file or Python) still lets commands through, with an explicit exit 0. A guard in `~/.claude` whose Python was removed cannot start, so it blocks every shell command, setup's included, until that Python is back or its entry is deleted from `~/.claude/settings.json` in a text editor. `/bindwright:update` brings the change to existing projects; the guards in `~/.claude` get it on their next install.

### Removed

- **The `architecture-graph` skill template** (#769). No setup has shipped it since v2.0.0, so the template, its entry in the engine's file list and the lines that kept it out of every setup are gone. The architecture pattern rules stay.

### Fixed

- **The review gate finds the routine review whatever the case of its heading** (#716). A review headed `## code review — My-Repo` was read as missing and spent the next attempt. `review-tiers.md` also says how the maintainer recovers when a broken gate script or gate settings file lands on a protected branch, and the runners guide says what the review loses when a Linux runner cannot download Node.

## [v3.2.0] — 2026-11-10

v3.2.0 moves the review tiers to Fable 5.2, names every session after its project from one computer-wide setting, and lets self-hosted runners without a Linux Node run the reviews in full.

### Changed

- **The review tiers move to Fable 5.2.** The routine review runs `claude-fable-5-2` at low effort and the deep review `claude-fable-5-2` at medium, both with the same `claude-opus-5-5` high backup. In a best-of-three, head-to-head trial against Fable 5.1 low on saved pull requests with known findings, scored by a two-judge panel, both settings missed fewer known defects for less money; the deep setting lists more findings the judges ruled out. Existing binds keep their pins until `/bindwright:update` or an edit to `.github/review-gate.yml`.
- **Session titles move to the computer setup, for every project.** The `session-title` hook is now a global extra in `~/.claude`, asked once per computer: every session is named after its project (the name setup saved, else the repo's folder), then `<Project> - <purpose>`, in projects Bindwright never set up too. Its files live in `~/.bindwright/session-titles/` instead of each repo's `.bindwright/sessions/`, with an allow rule so the purpose is written without a prompt, and `/session-start` writes the purpose to the file the hook names. Binds no longer write the project copy of the hook.
- **The `runners` mod's WSL disk figure stays current and shows real use.** While the runners run, the data inside the distro is read at most once a minute and the disk file every 15 minutes (both right after a start, the file after a stop), instead of hourly. The file's size is its allocated bytes, so a sparse disk shows what it takes on the host, and its hint reads `trim` (an `fstrim` inside the distro, no shutdown) instead of `compact`. The reading is shared by every session on the computer through the mod's store.

### Fixed

- **The review jobs install their CLI on self-hosted runners with no Linux Node** (#714). On a WSL runner whose only `npm` was the Windows one, the install left no Linux binary, so the review ran without its credits run and its backup. Each review job now downloads the official Node build into its temp folder when the runner has no Linux Node 22 or newer, checks it against a pinned checksum, and uses it only for the install.
- **The session-close count of code searches no longer reads a shell redirect as a path** (#733). A search of a folder outside the repo that ended in `2>/dev/null` counted as a plain search of the repo's code.

## [v3.1.0] — 2026-11-09

v3.1.0 fits Bindwright to projects the team does not fully control: a local review before each merge where no CI can run the AI reviews, the assistant's files kept off a client's or employer's repo, and required reviewers who must approve each pull request.

### Added

- A local review gate for projects where no CI can run the AI reviews (GitHub with apps and Actions blocked, or another site): setup offers it, off unless picked (`"localReview": true`), and `.claude/rules/local-review.md` has the session run two fresh reviewers on each change before it merges, with the CI reviews' bar and verdict rule. Nothing about the review is posted to the host.
- For someone else's project, setup asks whether to keep the assistant's files on this computer only. On a yes (`"localOnly": true`), `CLAUDE.md`, `.claude/`, `.bindwright/` and its other files for the assistant go into the clone's `.git/info/exclude`, never `.gitignore`, before any file is written, and the files meant for the whole team are offered one by one to keep or drop. A new engine command, `--local-exclude`, writes that list, and `/bindwright:update` refreshes it.
- A team project on GitHub can name required reviewers, people or `<org>/<team>`, with the new `prReviewers` setup answer: each pull request requests them, and the session merges only once GitHub reports the PR approved, waiting while a review is still owed or changes were asked for.

## [v3.0.1] — 2026-11-09

v3.0.1 lets the plugin directory accept Bindwright: the plugin no longer ships a file the directory refuses.

### Fixed

- The plugin no longer carries a `VERSION` file, which the plugin directory refuses from an organization that is not Verified because it has no allowed extension. The skills and the session-start notice read the plugin's version from its manifest, `.claude-plugin/plugin.json`, and the directory check refuses an extensionless file other than a license or `.gitignore`.

## [v3.0.0] — 2026-11-09

v3.0.0 gets Bindwright into the plugin directory: the plugin is now skills only, and everything that runs on your computer installs as a helper pinned by the plugin, after your yes. It also titles sessions after the project, sums up what changed when you update, and takes Bindwright back out cleanly with `/bindwright:remove`.

### Added

- Sessions in a set-up repo are titled after the project, then `<Project> - <purpose>` once `/session-start`'s plan is approved, instead of the CLI's title from the first message, so several sessions and their peer lists tell projects and tasks apart. A new project hook, `session-title.py`, sets each title once, so one picked with `/rename` stays until the purpose changes.
- `/bindwright:update` opens with a plain summary of every release since the version the repo was set up with, newest first: what is new, changed and fixed, and what the user may want to act on. A new engine command, `--releases-since`, reads the plugin's own changelog, which ships in the helper.
- `/bindwright:remove` takes Bindwright back out: the files setup wrote into a repo, except those the user changed or marked as the project's own, only setup's parts of shared files such as `CLAUDE.md`, the extras it added to the config folder (hooks, mods, the builder agent, the reply style), and finally the plugin itself. Two engine commands back it, `--remove-plan` and `--remove-files`, and `home.py` gains `remove-mod`, `remove-agent` and `remove-style`.

### Changed

- **Breaking:** the plugin now holds only skills, its manifest, icon, README and version, which is what the plugin directory accepts from an organization that is not Verified, so Bindwright can be installed from the directory. Everything that runs on the user's computer (both engines, the templates, the config-folder extras and mods, and the counts, layout check, notice and runner scripts) ships as the helper: two files attached to each GitHub release, one npm installs and one pip installs for computers with Python and no Node, built by the release workflow from the tag. Setup installs it on a yes, only when the download matches the SHA-256 the plugin pins in its `helper.json`, into `~/.bindwright/helper` for the user only, with no admin rights and no install scripts; `/bindwright:update` keeps it at the plugin's version, the session-start notice says when it falls behind, the doctor checks it, and `/bindwright:remove` deletes it. The rules a set-up repo gets run the counts send and the layout check from the helper; run `/bindwright:update` in each set-up repo after updating the plugin.
- The anonymous review counts, for a computer that turned them on, also send after each pull request the session merges, not only at session start, so a session open for days keeps the page current. Every trigger checks one saved time, the last send plus 24 hours, in place of the once-per-calendar-day check, so sends stay a steady day apart in any time zone.

### Fixed

- Setup installs lizard, which the size check needs, on a Python that refuses `pip install --user` because the system or Homebrew manages it (macOS with Homebrew, Debian, Ubuntu): it installs it into its own environment at `~/.bindwright/size-check-venv`, and the size check looks there too.
- The layout check no longer stops at random on Windows with `EBUSY` while the browser starts: it waits while the browser still holds its DevTools port file locked.

## [v2.4.0] — 2026-11-08

v2.4.0 lets setup finish on a fresh machine, stops the layout check from leaving browsers running, and shows on the page how many pull requests merged and skipped the AI review.

### Added

- The page's review results show how many pull requests merged and how many skipped the AI review, beside how many passed it on the first try, were fixed in 1 to 5 rounds, or needed deeper research: as totals, and under each project's bar with its exact counts.

### Fixed

- Setup no longer stops at its last step, removing its staging folders, which the project's own settings refuse as `rm -rf`. A new engine command, `--clean-staging`, removes only `.bindwright/incoming/` and `.bindwright/global/` and refuses a folder that is a link; `/bindwright:update` uses it too.
- Setup asks about installing lizard, which the size check needs, at the start with the other requirements instead of partway through, and on Windows checks that Git is Git for Windows, whose shell runs the guard hooks.
- The layout check no longer leaves headless browsers running. On Windows, Edge's launcher exits at once and hands off to the real browser, which only a clean finish used to close: the check now stops the browser itself, on a stop signal too, and each run first stops browsers that runs killed outright left behind.
- A team project without the AI reviews, on another site or on GitHub with them off, no longer reads in the collaboration rule that a 🔴 review verdict blocks its merge: a failing check or a reviewer's requested change does.

## [v2.3.0] — 2026-11-06

v2.3.0 sets up projects on GitHub whose organization blocks GitHub apps, Actions and boards.

### Added

- Setup has a fourth answer for where the code lives: GitHub, but the organization, job or client blocks GitHub apps, Actions and project boards. The project keeps branches, pull requests and issues, gets no workflow, review gate or board, and its rules run the tests and the size check on the computer before each push instead of counting on CI. When the organization blocks the GitHub CLI's sign-in too, the rules hand each pull request step to the user on GitHub's web page, with the title and body ready to paste.

### Fixed

- The `ci-watch` mod ends a watch without waking the session when the pull request still shows no check after ten minutes and the repo has no workflows. It used to wait an hour for checks that never come and then wake the session. Checks from outside Actions, such as commit statuses from another CI, are watched as before.
- A team project set up without the AI reviews no longer reads, in `CONTRIBUTING.md` and the collaboration rule, that an AI review verdict gates every merge.

## [v2.2.3] — 2026-11-06

v2.2.3 completes the plugin's directory listing.

### Changed

- The plugin names its documentation, support page, privacy policy and terms of service, which the plugin directory shows on its listing.

## [v2.2.2] — 2026-11-05

v2.2.2 takes the last download-and-run command out of the shipped review workflows, for the plugin directory's checks.

### Changed

- The review workflows install the CLI from npm, at the exact version npm's `latest` channel (or `stable`, for the backup) names, instead of piping the install script into a shell. A self-hosted runner needs Node 22 or newer for that; without it the review runs on the action's own CLI. npm runs in global mode, so a `.npmrc` in a PR cannot choose the version or the registry of its own review. Any failure still falls back to the action's own CLI.

## [v2.2.1] — 2026-11-05

v2.2.1 gets the plugin ready for the plugin directory's checks: it declares no hooks, and the daily notice runs from `/session-start` instead. It also fixes when the bundled usage-guard mod compacts and wraps up, and where the budgets row reads the wrap-up level.

### Changed

- The plugin declares no hooks. The daily notice that the plugin or the repo's Bindwright files are behind, and the opt-in review counts send it starts, now run when a session starts with `/session-start`, which every setup writes; a plugin installed from the plugin directory updates through Claude Code's plugin auto-update, which an install from Bindwright's own marketplace link gets once it is turned on for that marketplace in `/plugin`. A repo set up with v2.2.0 or earlier gets that step once `/bindwright:update` runs in it; until then it shows no notice and sends no counts.
- The review counts read only the one setting that names a local counter, not the whole environment.

### Fixed

- usage-guard compares the context fill with "Compact before a pause above" unrounded, so a fill just under the setting no longer compacts. The setting's default is 35%, and the wrap-up default is 95%.
- session-facts reads the wrap-up level from usage-guard's settings file first, with the same check usage-guard uses, so the plan chips turn red where usage-guard wraps up.

## [v2.2.0] — 2026-11-05

v2.2.0 opens Bindwright to people new to programming: setup works for a project without GitHub, says in plain words which tools are missing and how to get them, and installs with one command, with no Git and from the Claude desktop app. It also gets the plugin ready for the plugin directory and makes each review tier post exactly one verdict, checked by the gate's reader before it is posted.

### Added

- **Setup for a project without GitHub** (#631, #633). Setup first asks where the code lives: GitHub, just this computer, or another site (GitLab, Bitbucket and the like), saved as `advanced.codeHost` (`github`, the default, `local` or `other`). For `local` and `other` the AI reviews are off and the work state lives in the hand-off file; no board, private tracker repo, public roadmap, `.github/` workflows, issue and PR templates or review settings are written, and both engines refuse answers that need GitHub. A just-this-computer project is one person's: `git.md` gets a "Save points" section in plain words instead of branches and pull requests, and the other shipped files drop their branch, CI, push and pull-request steps. Another site gets `.claude/rules/code-host.md`, which says how to read each GitHub step there and lists the GitHub-only parts left out. Answers saved before this release read as `github`.

- **Plain words for first-time users** (#633). With no Git name or GitHub sign-in, setup asks "Have you used Git and GitHub before?"; "Not really" words the rest plainly and recommends the safe answers, and setup sets the Git name and email on a yes when they are missing.

- **Setup says what is missing and how to get it** (#627, #630). Setup checks for Git before it looks for the repo and stops with a plain explanation when Git is missing or neither Node 18 nor Python 3.8 is there, with the install route for the user's system: winget on Windows and `xcode-select` on macOS, both offered to run on a yes, and on Linux the package-manager command to run yourself.

- **The packed plugin on its own branch** (#421). Each published release also writes the packed plugin to a `plugin` branch, the layout the plugin directory installs from, and the plugin gains an icon and an install line for its listing.

- **Where session scratch goes** (#531). `token-efficiency.md` asks every session to keep scratch files, test copies and captures in its scratchpad or the project's git-ignored build folder, never a fixed folder such as `C:/tmp`, since the CLI deletes a session's scratchpad with its transcript after `cleanupPeriodDays`.

### Changed

- **Install with one command, with no Git, and from the desktop app** (#631). The install command adds the marketplace from its address on the project's site, so installing needs no Git, and the page's Install section switches its steps between the CLI and the desktop app, where `/plugin` does not run: there a line pasted into the chat installs the plugin.

### Fixed

- **The routine review posts from a job apart from its reviewers** (#456, #460). The review attempts run with a read-only job token, and a second job checks the review again with the gate's reader and posts it, so no reviewer process shares a job whose token can write checks. A run whose PR has a newer head posts nothing, a deep-review request with automatic escalation off is posted only when one is owed, every GitHub call in the repair step has a time limit, and the CLI installs into a home folder of the job's own.

- **The deep review posts once, after every attempt** (#458, #628). The deep attempts post nothing: each returns its review as structured output, the workflow checks it with the gate's reader, and one step posts the first readable review as the review app. A crashed, hung or late attempt can no longer leave a second verdict that buries the first, and a run whose PR has a newer head posts nothing.

## [v2.1.0] — 2026-11-05

v2.1.0 adds two computer choices to setup (a plain reply style and the work language), opt-in review counts from real projects that feed the page's evidence, a helper that sets up local CI runners, and a layout check for visual work. It also fixes how the bundled mods follow a `/clear`, and closes gaps in the review gate and the two engines.

### Added

- **A plain reply style** (#532). Setup asks once per computer whether to install `straight-talk`, an output style that keeps chat replies short and plain, the answer first; `home.py add-style` copies it into `~/.claude/output-styles/` and turns it on, and keeps a copy the user already edited. `/output-style default` turns it off.

- **The work language** (#522). Setup asks once per computer which language the user works in, English or Spanish. For Spanish, `home.py set-language` sets the CLI's `language` setting, so replies come in Spanish, and writes `~/.claude/rules/work-language.md`, asking for commit messages and code comments in Spanish unless a project's own rules name a language. The setup's own files stay in English. The settings page lists the new row.

- **Opt-in review counts** (#551). Asked once per computer and off unless the user says yes: each day, each set-up project the user picks sends six numbers about the user's own merged pull requests (reviewed, caught, deep reviews, held back six or more rounds, merged, red rounds) under a random id, with no names, code or links. Past pull requests are counted in daily batches. A Cloudflare Worker keeps the totals, and the page's evidence section reads them.

- **A runner setup helper** (#586). `/bindwright:runners` measures how long recent jobs waited and how many ran at once, recommends how many local runners the machine can take, and walks through installing them. The runners mod shows the WSL disk file against the data in it and suggests compacting past a 10 GB gap (#581).

- **A layout check for visual jobs** (#553). `plugin/hooks/layout-check.mjs` opens a page headless at phone and desktop width and fails on overlapping elements, text that overflows its box and sideways scroll; the builder agent's brief runs it on every job that changes a page.

- **A doctor check for hook programs** (#530). `/bindwright:doctor` reports a global hook whose program is no longer on the computer, and setup writes `python3` or `python` for the hook launchers when the PATH finds that same interpreter, so a moved Python install no longer breaks every hook.

### Changed

- **The board without the hand-off note** (#493). Setup offers a GitHub board on its own, with the hand-off note as a separate choice.

- **The page** shows its sections open, keeps one terminal size, and sets the mods side by side.

- **The review workflow templates** match the review action pinned at v1.0.266, and their pin update notes are corrected (#410, #598).

### Fixed

- **Mods after a `/clear`** (#618, #622). The tasks panel shows the new session's list and carries the last session's unfinished tasks over at its first prompt; ci-watch keeps polling its watched pull requests and wakes the session when they settle.

- **A shared-PC seat claim under contention** (#607). A claim keeps waiting while the lock changes hands, and gives up only when one holder keeps it for 10 s or after 15 s in all, inside the time the mod's hooks give one call.

- **An oversized message in the compaction hand-off** (#591) is cut to the hand-off's budget instead of crowding out the rest.

- **The review gate's verdict window** (#433, #434) is taken from GitHub's clock for both tiers, and the gate fails with a clear reason when its checkout fails.

- **The two engines** refuse writes through a linked parent folder (#467), word unreadable files and huge numbers alike (#471), and refuse answers they would export differently (#473).

- **The research count** skips searches outside the repo (#462), and two misleading lines in shipped files are corrected (#345).

## [v2.0.0] — 2026-11-04 — Bindwright

v2.0.0 renames the project to **Bindwright** and replaces the v1 configurator with a Claude Code plugin. `/bindwright:setup` asks a few questions in the session (computer questions once, project questions in every project) and writes the setup through one bind engine with JavaScript and Python twins; `/bindwright:update` keeps it current with a three-way merge that never overwrites hand edits. The site is a landing page with the install steps, every setting and its default, a comparison, and the review results from real projects. The plugin installs from this repo's own marketplace.

### Added

- **Release project files** (#342). `SECURITY.md` (private reports through GitHub, what is in scope), `CODE_OF_CONDUCT.md` (the Contributor Covenant 2.1), `LICENSE-MIT-0` for the files setup writes into a project, and a notice that Bindwright is not made by, endorsed by or affiliated with Anthropic.

- **A private repo for the work items** (#540). `advanced.trackerRepo` names a private repo that holds the issues when the code repo is public, since a public repo's issues are public whatever the board's setting. `tracker.md` adds `--repo` to its issue commands and filters the board by that repo, PR bodies link its issues by full name, the public roadmap script reads the private items from it, and setup offers it whenever the code is public. It can never be the public roadmap repo. `/bindwright:update` and the doctor fill in the default for any answer a project saved before that answer existed, so older projects keep working.

- **A warning whenever the full-detail board is public** (#538). `tracker.md` now checks the board's visibility before every board read and, when it is public, opens the reply with a plain warning and the command that makes it private again, since a board can be made public on GitHub without going through setup. `/bindwright:doctor` lists it as its most serious finding.

- **Setup asks its own questions** (#534). `/bindwright:setup` needs no setup code: it asks about the project on every run (who works on it, whose it is, private or public, AI credit in commits, which checks run, how the assistant works) and about the computer only the first time (the code-search tool, global instructions, a push guard for every project, the mods), saving those in the personal settings layer. It also asks where the work state lives (a GitHub board with a short hand-off note, issues only, or a detailed hand-off file), creates the board, and asks whether to keep it private, add a clean public copy, or, after a plain warning, publish it in full. Every setup ends by listing the computer choices and where to change them; `/bindwright:setup global` asks them again. A `bw1-` setup code still works. The engine fills in the defaults for answers given on standard input, as it does for a setup code.

- **An optional public roadmap** (#494). With the `github` tracker, `advanced.publicRoadmap` (off by default) names a public repo, and `.github/scripts/public_roadmap.py` mirrors into it only the issues whose body has a `### Public summary` section, under the same numbers, with the title and that section and nothing else. `check` lists text that would leak: brackets and angle brackets (links, images and HTML need them), code, file paths, pull request and branch references, identifiers, tuning constants, links to private issues, names from the settings file's `hidden` list (its `allowed` list lets public words such as `iOS` or `Node.js` through), and wording about AI models or code review. `push` refuses while `check` reports anything, then creates, edits, closes, reopens and links the public items, copies chosen board fields, and withdraws an item whose summary was removed. `tracker.md` gains the rule, and `/session-close` runs it after the issues are updated.

- **A clean-code rule and a comment audit method** (#497). `clean-code.md` sets the readability bar for code files: comments say what the code does now, one line by default, with no history, planning codes or dates; names are spelled out; one job per function; no copies; match the file. The review guide blocks a breach. `docs/comment-audit.md` trims the comments of existing code area by area, with a check that the code itself stays the same.

- **A doc-currency check at session close, and a drift audit** (#498). `/session-close` now searches the living docs for every name, path, command and number the session's diff changed, and fixes claims that no longer hold. `docs/docs-audit.md` is the full sweep for stale docs, comments that contradict code, rule breaches and size limits: fixed in area batches, with cross-area fixes on a tracked list and false positives recorded with their reason.

- **A security rule and posture template** (#495). Every setup ships `.claude/rules/security.md`: nothing secret ships, every shipped artifact is assumed readable, reverse engineering included, secrets live server-side or in the platform's secret store, a leaked secret is rotated first, and downloads and plugins are parsed as untrusted input. `docs/security-posture.md` is the fill-in record it points to: threats ranked by cost, a credential inventory, account hardening, what ships in each build, export-time hardening and download trust boundaries.

- **`/bindwright:audit`** (#420). A new plugin skill measures how the repo's rules held up in its recent Claude Code sessions, from the logs the CLI keeps under `~/.claude/projects/`, and proposes exact edits to the rules that did not hold, each applied only on a yes. The engine (`engine/audit.js` and its Python twin, run as `cli.js --audit` or `bind.py --audit`) reads the newest 50 sessions with their subagents, counts a call copied into a resumed or forked session once, and checks five rules where the repo has them: the commit message format, the attribution guard's blocks, the code-research tool against Grep and Glob, a task list in sessions with three or more edits, and `gh run watch`. Each check reports how often the rule applied, how often it broke, and up to three examples. A command counts only where it starts a line or follows `;`, `&`, `|` or `(` outside quotes, so a search or message that merely names it does not. It leaves outdated advice, stale paths and contradictions to the built-in `/doctor prompt-audit`.

- **A bar every test must clear, and a way to audit a suite against it** (#496). `testing.md` opens with when a test earns its place: it guards something a user would notice or a hard contract, fails for one reason (near copies fold into one table of named rows), and checks outcomes, never internals. Mutant checks are kept only for a formula that already broke once or for codecs, fixed-point math and determinism, seeded sweeps only where no table can list the input, and benchmarks stay out of the pass or fail suite. The review guide blocks a new test that misses the first three. `docs/test-audit.md` is the audit method: scan per rule, then list A (mutant checks kept only when the old version was real), list B (fold only same-shape tests, every row named and traced) and list C (keep sweeps that reach input no table can list), landed in small PRs with the suite green.

- **A hand-off file beside the board, and one roadmap that stays true** (#493, part 1). With the GitHub tracker, `/session-close` now also rewrites `.bindwright/handoff.md`: about ten lines that point at the issues the session worked on and the one to start with, kept out of git through git's local exclude file (`git rev-parse --git-path info/exclude`), and `/session-start` reads it first (`handoffFile`, on by default). With the file tracker, the hand-off file is joined by one `ROADMAP.md` in place of module roadmaps: Now, Next and Later, one line per item with an id, finished items moved to `CHANGELOG.md`, and `/session-start` flags any Now item whose branch is merged or gone.

- **Setup reads the CLI version the session runs** (#422). Before offering the mods, `/bindwright:setup` and `/bindwright:join` take the version from the session's `AI_AGENT` variable instead of `claude --version`, since the desktop app runs its own copy of the CLI, which can be older than the one on the PATH. Skipped mods come with a one-line reason, and setup says in one line why the built-in "You should know" mod stays off.

- **`/bindwright:report`** (#470, part 2). Files a bug against Bindwright the way the CLI's own feedback command does: it drafts the report from what failed and the doctor's findings, the engine (`--report`, `engine/report.js` and its Python twin) replaces the repo path, home folder, user name, emails and tokens with placeholders, and the skill shows the whole report and files it with `gh` only on a yes, or hands over a prefilled new-issue link. Setup, update and the doctor offer it when the engine fails.

- **`/bindwright:doctor`** (#470, part 1). A read-only health check of a set-up repo and this machine that says what is wrong in plain words and how to fix each thing: broken or missing setup files, a repo older than the plugin, missing guard hooks, staged files still waiting, settings the layers ignore, extras the project expects, and a CLI too old for the installed mods. It reads the version of the CLI the session actually runs, so Claude Desktop's own copy is caught too. It also runs the review gate's `--check`.

- **A Bindwright marketplace, served from GitHub releases** (#421, part 1). `tools/pack_plugin.py --zip FILE` builds the plugin's release zip from the files git stores at a ref, not from the working tree, so every machine gets the same bytes whatever its line endings, and `--marketplace` writes `.claude-plugin/marketplace.json`: one `bindwright` entry whose `archive` source is that release's zip, pinned by its SHA-256. The plugin folder gains the `README.md` the plugin directory asks for. Users add the marketplace with `/plugin marketplace add starfoxcom/claude-code-templates` once the first release carries it.

- **The daily notice reports setup drift** (#419, part 3). When the repo's shared setup rates an extra `required` or `recommended` that this machine lacks and nobody declined, the once-a-day notice names it and points at `/bindwright:join`. The packed engine's `runSettings` decides, so the notice and join never disagree; any error leaves the line out.

- **`/bindwright:export` and `/bindwright:join`** (#419, part 2). Export records which `~/.claude` extras the project requires or recommends, and which settings no one may override, in `.bindwright/project.json`. Join, on a teammate's machine, checks tracker access, the code-research tool and each missing extra with a yes or no, remembers every answer in the person's own settings layer, and ends by starting the session. The engine writes both through `--export` and `--remember` (`engine/share.js` and its Python twin), refusing any value the layers would ignore and any write through a symbolic link.

- **Settings layers** (#419, part 1). `engine/layers.js` and its Python twin resolve Bindwright's settings from three layers: personal (`~/.claude/bindwright/settings.json`), the project (`.bindwright/project.json`, whose new optional `setup` object rates extras as required or recommended and lists the settings no one may override) and personal-in-this-project (`.bindwright/local.json`). `cli.js --settings DIR` and `bind.py --settings DIR` print the result with the extras this machine has and the drift between them. Files are data only: unknown keys and bad values are listed and never applied, and a file from a newer schema is refused. The format is in `docs/v2/HANDOFF.md`.

- **Daily update notice** (#418). The plugin's first hook, `plugin/hooks/notice.mjs`, runs at session start and, at most once a day per repo, says when the repo's Bindwright files are older than the plugin (pointing at `/bindwright:update`) or a newer plugin is out. It reads the released version from `VERSION` on `main` at most once a day with a two-second timeout, caches what it found in `~/.claude/bindwright/notice.json`, and says nothing offline, when nothing is behind, on any error, or on a machine without Node.

- **`/bindwright:update`** (#418). A new plugin skill brings a set-up repo up to today's templates without losing its own edits. The engine (`engine/update.js` and its Python twin, run as `cli.js --update` or `bind.py --update`) rebinds the answers saved in `.bindwright/project.json` and merges each file three ways with `git merge-file`, against the render saved in `.bindwright/pristine.json`. Files the repo never touched take the new text, edits on other lines merge in, and a clash on the same lines, or one that would change a `bindwright:keep` section, leaves the repo's file alone and stages the merge with all three versions marked for the user to settle. Owned files are skipped, new template files are written or staged, and files the templates dropped are offered for deletion one by one. Nothing is committed.

- **Code-size check with a ratchet** (#417). A new engine switch, `codeSizeCheck` (off by default), ships `.github/scripts/size_check.py` and a `Size check` workflow. The script reads its limits from the project's `code-size.md`, so the rule stays the one place they live, and measures file length, line length, and each function's length, complexity and parameters (through lizard, pinned in the workflow). Breaches the repo had at setup go in `.github/size-check/baseline.txt` and may only shrink; any new hard breach fails the PR, and accepted ones go in `exceptions.txt` with a reason. Without lizard the check fails rather than skipping rows silently. Setup writes the first baseline.

- **Hand-offs in the tracker** (#417, step 1 of `docs/v2/HANDOFF.md`). A new engine choice, `tracker`, replaces the `context_refresh_files` switch. With `github`, the default, the work state lives in GitHub issues: each issue's `### Current state` is the hand-off, project health goes in project status updates posted only when the state really changes, and a new rule, `.claude/rules/tracker.md`, holds both plus the `gh` commands for reading and writing them, with or without a Projects board. `/session-start` reads the open items and the newest status update instead of the hand-off file and `ROADMAP.md`; `/session-close` rewrites the issues it worked on after the PR step, so no hand-off PR or CI run is needed. `trackerProject` names the board (`"<owner>/<number>"`, held to GitHub's name rule since it lands in command lines). `file` keeps the old hand-off file and `ROADMAP.md`. Every bind also writes `.bindwright/session-steps.md`, where a project lists its own extra start and close steps; the engine leaves it out of the pristine render, since it is the project's from the start. The older page and `SETUP.md` do not read the new choice, as with `merge_style`.

- **Plugin skeleton and `/bindwright:setup`** (#330). `plugin/` holds the plugin's manifest and its setup skill; `tools/pack_plugin.py` assembles the installable plugin in `dist/bindwright/` from it, the engine's runtime files and the templates the engine reads, about 470 KB. The skill takes a setup code (`bw1-` plus the answers in base64url, made by the page), writes the files with whichever engine the machine has (`engine/cli.js` for Node, `bind.py --code ... --write ...` for Python), merges the files the repo already had, fills the placeholders only the repo can answer (description, stack, lint, type-check and test commands, languages, owners), and trims the code-size table to the repo's languages. It never overwrites a file without a yes and commits nothing. Tests check that both decoders read every code alike and refuse bad ones with the same message, that both writers and both commands write the same bytes, and that a fresh pack binds what the repo's engine binds. The engine now checks the answers' shape first, since a setup code can carry anything. Every bind also renders the files offered for the user's own `~/.claude` into `.bindwright/global/` (the global `CLAUDE.md` additions, the memory index, the push guard, the attribution guard when the guards live in `~/.claude`, and the research hook for CodeGraph or a custom tool), so the page, the zip and setup share the same bytes. Setup offers each one separately, plus the chosen research tool's install commands and the mods, and installs only what the user agrees to through `engine/home.py`, which backs up `~/.claude/settings.json` before every change, registers hooks in the launcher form that a missing file cannot turn into a block on every command, and keeps an installed mod's own edits. The pack grows to about 1.3 MB with the mods, without their tests.

- **Python twin of the bind engine.** `engine/model.py`, `render.py` and `bind.py` (standard library only, Python 3.8+) produce the same files as the JS engine, byte for byte, so setup can run wherever Node or Python exists. `python engine/bind.py < answers.json` prints the file set as JSON. A golden test binds about 200 answer sets with both engines and fails on any difference in files or in error messages. To make the two match, the JS engine now sorts files in plain character order instead of the browser's locale order, and checks the type of every answer (a project name given as a number, or a tool named `toString`, used to slip through).

- **Code-research tool profiles as data, and a custom tool** (#329). `_core/global-template/hooks/code-research-profiles.json` moves to schema 2: one profile per engine tool (tokensave, none, custom) with install commands per OS, the step that wires the tool into the agent, per-project indexing, the MCP entry for manual setup, and who provides the search-redirect hook. Every command was checked against the tool's README; setup is to show each one and run it only with consent. The ast-grep, Sourcegraph, ctags and Semgrep profiles, and their blocks in the global `CLAUDE.md.additions`, are gone; that file keeps blocks only for the tools setup offers. A new engine value, `codeResearch: "custom"`, takes a name and an https URL from a new `codeResearchCustom` answer and derives the kebab name, bypass marker and adherence pattern, which counts only MCP tool calls so a name like "Grep" cannot count the built-in tools; `/find` gets a sequence for it. An engine test keeps the profile keys and the global blocks equal to the engine's tool list.

- **Project file list for the writing rule.** A new engine switch, `shippedTextPaths`, sets which files the writing rule (`shipped-text.md`) applies to, as a list of globs. It replaces the rule's default list (README, changelog, `docs/`, translation files), which suits projects that ship text in other file types or keep `docs/` internal. Left unset, the rule keeps its default list. Globs with quotes, backslashes, line breaks or outer spaces are refused.

- **Guard hooks ship inside the project.** A bind now writes `.claude/hooks/run-hook.sh`, `push-guard.py` and `no-ai-attribution.py`, registered in a committed `.claude/settings.json`, so teammates and cloud sessions run the guards too. The launcher finds Python 3.8+ outside any virtual environment, fails open when a file is missing, and steps aside for a guard already registered in `~/.claude/settings.json`, so a guard never runs twice. A `.gitattributes` keeps `*.sh` on LF line endings. Two new engine switches: `hookLocation` (`repo`, the default, or `home`, which ships no project hooks and leaves SETUP.md Phase 7c and the new 7d to install them in `~/.claude`) and `attributionGuard` (on by default). The attribution guard denies AI attribution (an AI co-author trailer, a "generated with" line, session links, the robot emoji) in git and gh writes and the message files they name, while plain mentions of a tool pass. Turning it off also drops the `attribution` settings, the git rule's no-attribution line and the review workflow's attribution scan. `.gitattributes` and `.claude/settings.json` land in `.bindwright/incoming/` for merging, and the hooks are copied byte for byte. The shipped hooks are the files this repo runs; an engine test fails when the copies drift.

- **Global push guard** (PR #158). `_core/global-template/hooks/push-guard.py` is a `PreToolUse` hook for Bash and PowerShell that SETUP.md Phase 7c installs in `~/.claude` on every bind (with the Python interpreter it finds, in exec form). It reads the command's text with quoting removed and blocks force pushes that text rules cannot see (`-f` inside a short-flag bundle such as `-qf`, `--mirror`, `+` refspecs, forcing `-c` settings and one-off aliases, anywhere in the command, including inside `$(...)`, `sh -c`, `eval` or a heredoc), and keeps `--force-with-lease` allowed. It never asks. Text that only mentions a force push is blocked too, as, rarely, is a plain push chained after a quoted string that spans lines or in a Bash command with a `\` ending a line when a force word follows it anywhere; the message says to pass such text in a file, or to put such a command on one line or run the push as its own command. It is a safety net for force pushes written the ordinary way, not a sandbox; its docstring and the setup question list what stays out of reach. Its reading is linear in the command's length, so it answers well inside the hook timeout. Setup lists the guard in the plan it shows before applying, and asks `[y/N]` before adding a global `Bash(git push:*)` allow that lets pushes skip the prompt in every project.

- **Pre-commit tool slot promoted to profile-driven config generation**, following the `code_research` precedent (project-local rather than global). Adds `_core/project-template/precommit/precommit-profiles.json` (a lean per-manager profile: `config_filename`, `template_ref`, `activation_command`, `runtime_note`, `url`) plus config templates for **husky** (`.husky/pre-commit`), **pre-commit** (`.pre-commit-config.yaml`), and **simple-git-hooks** (`.simple-git-hooks.json`); the existing `lefthook.yml.template` moves into the same directory. All four carry the shared `{{LINT_COMMAND}}` / `{{TYPECHECK_COMMAND}}` / `{{TEST_COMMAND}}` placeholders. Adds the `precommit_hooks_scaffold` boolean to the four `bundles/*/bundle.toggles.md` (OFF/ON/OFF/ON) + the `TOGGLES.md` master catalog, a `key` field per precommit option in the two primary configurator mirrors (`redesign/data.jsx` + `index.html`; the `index.legacy.html` fallback keeps its keyless `<select>` schema), and a per-manager `<!-- TOGGLE:precommit:<value> -->` section in `git.md` nested under the scaffold gate. The bind **writes config + emits the activation command as an instruction — it never runs installs** (the install-hint surfaces the manager's runtime note + URL). Five placeholders (`TOOLS_PRECOMMIT_NAME`, `TOOLS_PRECOMMIT_URL`, `LINT_COMMAND`, `TYPECHECK_COMMAND`, `TEST_COMMAND`) were registered in the `claude-code-review.yml` canonical scan first (#141). (Originally a v1.3.0 "Known follow-up" labeled for v1.4.0; v1.4.0 shipped past it, so it lands here for the next cut.)

- **Mods for `~/.claude`** (Claude Code 2.1.287+). `_core/global-template/mods/` ships ten function-hook plugins, each with its manifest, hooks module and tests: `session-facts` (local time, context fill against the compaction window and plan usage on every prompt, plus a budgets row above the prompt), `session-info` (model, effort, project and git branch in a band row), `compact-handoff` (compaction as a budgeted hand-off that keeps the person's messages word for word, plus a transcript `recall` tool), `ci-watch` (watches a pushed PR's checks locally, shows each PR's progress in a band row and wakes the session once), `shared-pc` (one session at a time runs heavy work on a shared machine), `skill-check` (one follow-up turn when a skill's run skips a required step, with example contracts for `/session-start` and `/session-close`), `tasks` (keeps the task list current and visible), `usage-guard` (saves work and pauses sessions near a plan limit, then resumes after the reset), `runners` (local CI runners in a band row, with Start and Stop) and `mods` (`/mods` opens a pane listing the loaded mods and the slash commands they add). All but `runners` and `shared-pc` are recommended on; those two are opt-in. They install through `CLAUDE_CODE_PLUGIN_DIRS` and keep their data under `~/.claude/mods-data/<mod>/`, and run in both the terminal and the Desktop app's Code tab; the tests draw each band and pane on both surfaces. `mods/README.md` covers install, options, tests and notes for writing a mod.

### Changed

- **The project is Bindwright** (#342). The repo moves to `starfoxcom/bindwright` and the site to `starfoxcom.github.io/bindwright`; every link, the plugin's homepage and update check, the bug-report link and this repo's own saved answers follow. GitHub forwards the old repo address; the old site address does not.

- **Code-search choices cut to tokensave, none and custom** (#564). A head-to-head test ran tokensave, CodeGraph, Serena, codebase-memory-mcp, the LSP plugins and no tool on the same 40 questions and 6 multi-step tasks across two repos. Every setup answered correctly, plain search included; the tools differed only in speed and cost, and none beat tokensave on either, so setup, the profiles, the global `CLAUDE.md.additions`, the `/find` skill and the settings page offer only tokensave (recommended), none and custom.
- **Every extra starts on.** The deeper review for risky changes, the visual-steps rule, the plain-writing rule and the code size check are now on by default for every setup, solo projects included. Each one can still be turned off.

- **Setup codes refuse anything the page does not offer.** A code with a key the engine does not know, at any level, is refused, and so is one that carries `repoUrl`, `licenseHolder`, `codeResearchCustom` or `shippedTextPaths`, which the page never sets, so a tampered code cannot put text into the files the assistant reads. Saved answer files are unaffected. The page shows its setup command only when the code passes the same checks.
- **Error messages quote bad values safely.** When a setup code or saved answer file holds a value the engine refuses, the message quotes at most 40 characters of it and escapes quotes, line breaks and other control characters, so a tampered value cannot add lines to the message the assistant reads.
- **A third setup answer: is the project private?** The second question becomes "Mine" or "Someone else's" (open source, a client, or a team the person joined), and every project is asked whether it is private. For your own project it picks the default license: Proprietary when private, MIT when public. For someone else's project it turns on the `confidentiality` rule and `audit_trail_commits` when private and leaves them off when public. Answers saved before this question read `private` as equal to `client`, so they bind as before.
- **Someone else's project no longer gets a `LICENSE`**, since the owner's license stands. On `/bindwright:update`, an untouched `LICENSE` from an earlier client setup is offered for deletion and the person decides; an edited one stays.
- **Setup codes carry only the non-default answers.** A `bw1-` code holds `team`, `client` and `private` plus any value that differs from their defaults, and decoding rebuilds the rest, so the page's setup command stays short. Older full-length codes still decode, and `encodeSetupCode(answers, { full: true })` still writes them.
- **Review findings block only when the PR causes them.** `review-tiers.md` gains "What a finding blocks on": a finding blocks when it is a regression from the base branch or breaks what the PR says it does; a gap the base branch or the comparable community tool already shares becomes a follow-up issue instead. The bar goes into every reviewer prompt from the first round, each finding is sorted against it before any fix, fixes stay minimal with no new features (the other copies of a mistake being fixed are still fixed in the same commit), and every sixth red round in a row brings a look at how others solved the problem and a simpler design.
- **ci-watch asks for a step back instead of refusing pushes.** The fix-round limit no longer refuses a push after six red rounds in a row. Every sixth red round (6, 12, 18, ...) the failure wake asks the session to research how others solve the problem, pick the simplest design that removes the whole class of findings, tell the user, and keep going. `/ci-watch rounds` shows the count and when the next step back is due. The user-only reset, the guard on the count's file and the push reader that only the refusal used are gone.
- **Agent calls follow the session's model** (#331). `token-efficiency.md` gains an "Agent calls" section: `Workflow` and agent calls leave `model` and `effort` out, so they run on the model and effort the person picked for the session instead of overriding it.
- **Long sessions keep working through a compaction.** `token-efficiency.md` § Long sessions no longer sends a session to the close ritual as its context fills: an approaching auto-compaction is no reason to stop, and `/session-close` runs when the maintainer asks or every task is done. Without a compaction hand-off, the task list is kept current instead. The `session-close` skill's description says the same.
- **Review workflow templates carry an effort and a backup reviewer.** Both tiers default to Fable 5.1 at low effort and fall back once to Opus 5.5 at high: the routine tier when its main attempt returned no review the gate can read, the deep tier at once on a spent usage allowance and otherwise after one same-model retry that also left no verdict. Four new bind placeholders (`REVIEW_DEEP_EFFORT`, `REVIEW_ROUTINE_EFFORT`, `REVIEW_BACKUP_MODEL`, `REVIEW_BACKUP_EFFORT`) join the two model ones, the action pin moves to v1.0.213, the backup runs on a job-private newer CLI, reviewers may read git history and cannot start helper agents, and each gate names the attempt that wrote the verdict. The page and docs describe the tiers without naming a model.
- **Merge commits are the default merge style.** The engine's `mergeStyle` now defaults to `merge`, so a bind's `git.md` merges every PR with `gh pr merge <pr> --merge --delete-branch` and each branch stays visible in the history graph. `squash` and `rebase` remain the other options. This repo's own rules (`CLAUDE.md`, `git.md`, `token-efficiency.md`, `collaboration.md`) switch to merge commits too.
- **The deny list moves to the committed settings, in two profiles.** `.claude/settings.json` now carries `permissions.deny`, so teammates and cloud sessions get it; `settings.local.json` keeps only the allow list. A new engine switch, `denyProfile`, picks the list. `standard` (the default) keeps the force-push, `--mirror`, `--upload-pack` and `gh repo sync --force` rules (`--force-with-lease` stays allowed) and adds direct pushes to the main and development branches (by name, `HEAD:` refspec, `refs/heads/` or deletion), interactive rebase and `gh pr merge --admin`. `strict` adds `git reset --hard`, `git clean -f` in its common spellings, deleting the main or development branch locally, `gh repo delete` and `gh api` DELETE calls. `git reset --hard`, `git clean -f` and `git branch -D main`/`develop` were in the old default list and now come only with `strict`; `git branch -D master` is gone, since the main branch is `{{MAIN_BRANCH}}`.
- **Workflow-only PRs from the maintainer's own sessions merge on two local reviews.** `review-tiers.md` no longer makes the maintainer read every PR that changes `.github/workflows/`, and `token-efficiency.md` and the review-workflow template's header comment point to it. No AI reviews such a PR in CI. When every commit in it was written in the maintainer's own sessions, two fresh subagents (not forks of the authoring session, each given only the diff and its prompt) review the exact head commit that will merge: one on the review steps and verdict rule of the routine-review prompt taken from the base branch's copy of the workflow, never the PR's own, running the pre-screen checks itself, and one as a whole-diff deep review. Neither posts to the PR; each returns its verdict to the author. Once both give 🟢, a PR comment records the head SHA and both verdicts, and the PR merges only while that SHA is still its head; any new commit re-runs both. Anything else, including a maintainer-opened PR that carries someone else's commits, still merges only after the maintainer has read its whole diff.
- **Project push rules narrowed** (PR #158). The project allow list keeps only a bare `Bash(git push)`, so pushes with arguments prompt unless the global guard's auto-approve is on. The deny list now covers `--force` and `-f` in every argument position, `-uf` bundles, `+` refspecs, `--mirror`, `git fetch`/`git pull --upload-pack`, `git remote --mirror` and `gh repo sync --force`. The `git push` stack-command chip is removed, and setup (canonical and the page's fallback copy) never renders a `git push` or bare `git` stack command as an allow rule.
- **`tokensave_entry_point` toggle renamed to `code_research_first`** with backward-compat alias resolution (shape pre-committed in SETUP.md Phase 1 step 4; mirrors the `developer_branch`/`default_branch` precedent). `code_research_first` is now the canonical toggle name across the catalog (`TOGGLES.md`), the four `bundles/*/bundle.toggles.md` default sets, the configurator (`index.html` + `redesign/data.jsx` + `redesign/bind.jsx` + `index.legacy.html` — toggle id, state keys, bind file-map, and the inlined SETUP stub), the canonical block-strip markers (`_core/project-template/CLAUDE.md`, `.claude/skills/find/SKILL.md` incl. its `:off` variant, `.claude/skills/session-close/SKILL.md`), `_core/global-template/README.md`, and SETUP.md's resolution + detection steps. The legacy `tokensave_entry_point` name is retained as a deprecated alias — manifests bound before the rename keep working (SETUP.md Phase 1 accepts it and warns; the inlined stub's cross-check tolerates it too). Alias removal stays slated for v2.0.0. No behavioral change to bind output beyond the emitted toggle key. (Originally tracked as a v1.3.1 follow-up; v1.4.0 shipped past that label, so it lands here for the next release cut.)
- **SETUP.md step 8e generalized** from a hardcoded `lefthook.yml` copy into a `tools.precommit` profile lookup (copy the profile's `template_ref` → `config_filename`, substitute the lint/typecheck/test commands, emit the profile's `activation_command`; `none`/`custom` short-circuit). Phase 1.5 Discovery now infers both `tools.precommit` and `precommit_hooks_scaffold` from config-file presence, and the `precommit_hooks_scaffold` gate label is de-lefthook-ified across all three configurator mirrors.

### Removed

- **The v1 page** (#491). The site's root now redirects to the v2 page in `page/`. Gone: the v1 configurator (`index.html`'s React build, `index.legacy.html` and its `redesign/` source), the review check that kept the JSX and the HTML in step, and the engine tests that read the v1 page's chips and setup copy. Deep review now fires on `_core/` and `engine/`, which renders every bind.

- **The v1 setup docs and bundles** (#572). `SETUP.md`, `TOGGLES.md`, `COMPARISON.md` and the four `bundles/` are gone: `/bindwright:setup` asks the questions and the engine renders the files. The shipped templates that pointed at `SETUP.md` (the code-research hook, the global README, the architecture and pre-commit notes) now point at the plugin, the README describes the plugin install, and the gate always reviews `plugin/`.

- **Status lines.** `_core/global-template/statusline.js`, `statusline.config.example.json` and `statusline-command.sh.template` are gone, with SETUP.md step 7b that installed the bash one. The Desktop app does not draw a command status line, so the mods draw the same facts as rows above the prompt instead, in the terminal and in Desktop alike: `session-info` (the session), `ci-watch` (CI), `runners` and `session-facts` (budgets). `session-facts` no longer writes a per-session file for the status line. On an existing install, remove the `statusLine` block from `~/.claude/settings.json` and delete `~/.claude/mods-data/statusline/` and `~/.claude/mods-data/session-facts/`.

- **Session-start model + effort recommendation, context budget audit, and session-close outcome log** (PR #134). Removed the model/effort-selection apparatus added in v1.4.0 from the session-lifecycle skills, reverting `session-start` and `session-close` to their pre-feature structure. Gone: the context budget audit, the capability-tier ladder (Deep / Standard / Frugal), the session-archetype→tier matrix, the pinned-incumbent resolution sub-step + pins table, the `## Recommended setup for this session` emit block, and the `## Session model setup` outcome log + promotion-check nudge. Touches both the canonical templates (`_core/project-template/.claude/skills/session-{start,close}/SKILL.md`, `_core/project-template/CLAUDE.md` SESSION START) and their live `.claude/` mirrors, and drops a now-stale `SETUP.md` cross-reference to the removed discipline. **Rationale:** pinning the ritual to a specific model is a liability when model availability can change without notice, and in practice the recommendation added per-session context cost without changing day-to-day behavior. The CI PR-review model surface (`{{REVIEW_DEEP_MODEL}}` / `{{REVIEW_ROUTINE_MODEL}}`) is a separate concern and stays. No bind-UI/toggle change — the feature was always-on prose, never gated by a toggle. (This supersedes the in-cycle Deep-pin promotion recorded on PR #133, which never shipped in a release.)

### Fixed

- **The size check measures TypeScript functions right.** lizard loses its place after an object type inside a generic (`Promise<{ name: string }>`) and folds the functions after it into one, so a short function could fail the check. The check now reads each top-level statement of a `.ts` or `.tsx` file on its own, so a misread stays inside that statement.
- **Review jobs run the newest CLI release, with the stable release as the backup** (#436, #437, #439, #440, #442, #443, #445, #446, #448, #449, #450, #452, #453, #457). Each review workflow template reads the newest release when the job runs, from the channel the official installer reads, installs that exact version once and logs it. The credits run and the action's main attempts run that copy, where one job used to run up to three hand-pinned versions (the credits run's pin, the action's bundled CLI and an older backup pin). When the main review returns no review the gate can read, the backup model runs on the stable channel's release instead, so a newest release that installs but breaks at run time no longer fails every attempt; when the stable install fails, the backup reuses the newest copy. When the newest lookup or install fails, the action falls back to the CLI it bundles and the credits run is skipped. Routine review attempts post nothing: each returns its review and any deep-review request as structured output, a check runs the gate's own reader on the exact body to be posted, and one workflow step posts it as the review bot, with retries that never post twice. So an attempt that crashes, hangs or would post late cannot leave a second verdict, and only a review the gate can read counts; anything else hands over to the next attempt. When a deep review is owed, that step applies the label and posts the request (the reviewer's own, or the fixed brief). Deep review attempts are counted the same way, by the verdict the gate reads rather than how they exited, so one that exits cleanly without a verdict hands over to the retry and then the fallback; one that posted stops all later attempts. The error and summary lines name the CLI version each attempt ran, and an install that leaves no working binary says so. Every review attempt, install and download has a time limit, so a release that hangs or a stalled host fails into the same fallbacks instead of holding the job for six hours. The weekly pin check now covers only the action's commit and a test workflow's `PINNED_VERSION`.
- **Reviewers no longer inherit the maintainer's local allow list.** The review action loads every settings file by default, including `.claude/settings.local.json`, whose allow list lets a session commit, push and merge. Every review step in both workflow templates now passes `--setting-sources user,project`, so reviewers keep the project's rules, hooks and deny list and run only the tools their `--allowedTools` names.
- **Reviewers can only read the PR and comment on it.** The reviewer's bot token can write repo contents, and `Bash(gh *)` plus `Bash(git diff*)` let a reviewer steered by PR text merge other PRs, move tags, push, edit other PRs, remove the deep-review label, or write files through `git difftool` and `--output`. Every review step in both workflow templates now allows only `gh pr view/diff/checks`, `gh issue view`, `gh run view/list` and `Read`, plus, in the deep tier, comments on the reviewed PR (routine reviewers have no comment or label tool at all: the workflow posts their review); leaves git reads to the CLI's built-in read-only check; denies file edits, git writes and programs run by absolute path; and passes `--permission-mode default`, which overrides the `acceptEdits` mode the action sets for the deep tier. The routine job's Resolve step now applies a missed `needs-deep-review` label when the reviewer posted the trigger, so a refused label command cannot mark the deep check skipped.
- **Review workflow template no longer passes large PRs unreviewed.** `gh pr diff` fails with HTTP 406 past 300 changed files, so triage died and the gate read its empty output as a docs-only PR and passed it. Triage now lists files through the paginated files API (renamed files' old paths included) and reviews any PR whose listing fails or reaches the API's 3,000-file cap; `Evaluate review outcome` fails closed when triage does not succeed; the pre-screen and the reviewer read the diff with `git diff origin/<base>...HEAD`.
- **Canonical Step 4 trigger-comment guidance — backtick-skip clarifier** (PR #128). The canonical `_core/project-template/.github/workflows/claude-code-review.yml.template` Step 4 "CRITICAL — do not skip step B" paragraph was missing the live workflow's trailing sentence noting that an `@claude` token appearing only inside backticks or a code block causes the deep tier to silently skip. Completes the live↔canonical lockstep on that paragraph (the rest of the Step 4 block was reconciled in v1.4.0, #122).
- **Live review-workflow comments — stale lifecycle + bypass scope** (PR #129). Corrected stale `conclusion=neutral` lifecycle comments in `.github/workflows/claude-code-review.yml` + `claude.yml` (the `init-deep-check` job creates the `Claude On-Demand` check at `status=in_progress`; "neutral" appeared in no code path), and narrowed the admin-bypass-scope comment from `claude*.yml` to `claude-code-review.yml` (the glob wrongly implied `claude.yml` edits trip OIDC, contradicting `review-tiers.md`). Comment-only; the canonical templates already carried the accurate wording.
- **Canonical review prompt — full BINARY VERDICT RULE prose** (PR #131). The canonical `claude-code-review.yml.template` review prompt was an abbreviated version of the live one — missing the 🔴 "minor nit → 🔴 / all-clear-with-caveats = contradiction" clauses, the "'All clear on X' is allowed as a section heading, never as the verdict line" bullet, and the Step 2.5 "verdict stays binary regardless" clarifier — all of which the canonical's own `review-tiers.md` states in full. Mirrored so downstream binds inherit the complete contract. (The 🟡 block's auto-fire-specific "depth-pass follows" line was intentionally left out — the canonical 🟡 block is toggle-agnostic and must read correctly with auto-fire OFF too.)

These two + the #128 backtick-skip fix close out a full live↔canonical reconciliation audit of the review workflows that found **no behavioral drift** — only documentation/prose gaps.

## [v1.4.0] — 2026-06-15 — canonical-template parity + session-lifecycle tuning

v1.4.0 completes the **canonical-template + bind counterparts** of the live-workflow work that shipped in v1.3.0 (see [v1.3.0] § "Also shipped — CI review-gate hardening") — the two-tier review gate's Checks-API architecture, the routine reviewer prompt, the deep-review model, and the workflow-template tokenization now all live in `_core/` so downstream binds inherit them. It also adds **session-lifecycle intelligence**: a context budget audit and model/effort tier ladder at session-start, time-of-day awareness via an optional injection hook, and a session-close outcome log. Minor bump — new features, no breaking change.

### Added

- **Time-injection hook docs + AI awareness** (PR #104). New `_core/global-template/hooks/time-injection.snippet.md` documents an optional `UserPromptSubmit` hook that injects `[time] YYYY-MM-DD HH:MM:SS <zone>` into every prompt. Parameter-free — the zone is resolved at call time via `Intl.DateTimeFormat().resolvedOptions().timeZone` (Node) or `datetime.now().astimezone().tzinfo` (Python fallback, OS-localized form). `_core/global-template/README.md` § 4 documents installation; `_core/global-template/CLAUDE.md.additions` § "Time-of-day awareness" tells models to attend to the injected lines and trust them over terminal `date` re-derivations. Lifts GameProject's local fix into canonical so every downstream bind picks up the same time-of-day-awareness discipline without per-project bind substitution.
- **Routine reviewer prompt — FAIL-CLOSED enforcement, canonical template** (PR #106). The canonical `_core/project-template/.github/workflows/claude-code-review.yml.template` gained the three Step-3 additions the live workflow shipped in v1.3.0 (#105): a FAIL-CLOSED warning stating the parser is strict (`grep -E "🔴|🟢" | tail -n 1`) and bare `LGTM` is a missing verdict; a WRONG-formats list (bare `LGTM`, wrong emoji like ✅, missing `— must fix` suffix, caveats variants, trailing prose); a pre-post self-check. Keeps the canonical mirror in lockstep so downstream binds inherit the same strict verdict-emoji enforcement.
- **Session-start context budget audit** (PR #103). Canonical `_core/project-template/.claude/skills/session-start/SKILL.md` gained a "Context budget audit" step that inventories the eager-load corpus (`.claude/rules/*.md`, `MEMORY.md`, project + global `CLAUDE.md`, the session handoff, auto-loaded skills) and applies a free-context budget-adjustment table (≥75% → use the model matrix as-is; 60–75% → flag the tight buffer; 45–60% → escalate to the Deep tier's 1M-context variant; <45% → stop and trim eager-loads or switch to 1M context before starting). The step runs before the model + effort recommendation (renumbered to follow it); `_core/project-template/CLAUDE.md` SESSION START gained the matching step. Folds session *budget* (window pressure) into the model-selection ritual so every downstream bind measures eager-load cost before locking model + effort.

### Changed

- **OS-clock-first session-close** (PR #104). Canonical `_core/project-template/.claude/skills/session-close/SKILL.md` § "Update context" now checks the time-injection hook output as step 1 (authoritative when present); step 2 falls back to OS-clock-only terminal commands with NO hardcoded IANA strings (`'America/Mazatlan'` etc.). Hardcoded zones inherit US-DST assumptions that are wrong for non-US-DST locales — OS clock is always the right source. Live mirror `.claude/skills/session-close/SKILL.md` re-resolved against the new canonical.
- **Session-start model + effort analyzer** in `_core/project-template/.claude/skills/session-start/SKILL.md` and `.claude/skills/session-start/SKILL.md`. New step emits a `## Recommended setup for this session` block before the approval gate. The matrix is keyed to **capability tiers** (Deep / Standard / Frugal), not model versions — archetype → tier / effort — and a resolution sub-step turns the tier into a concrete `/model <id>` via a **pinned-incumbent rule** (the model the project's outcome log has *proven* — never newest-by-default) with a visible `<unverified — confirm via /model>` fallback that halts at the approval gate. Because the tier ladder names no model version, the **canonical carries zero model IDs and needs no per-release edit**; it stays generic + evidence-neutral and marked "starting point, not permanent answer". The project-local file maps this repo's archetypes (workflow YAML state-machine surgery / lockstep canonical+live edits / bind resolution / multi-PR cascade) to tiers and carries the single project-private pin block (`Deep → claude-opus-4-6[1m]`, `Standard → claude-opus-4-6`, `Frugal → claude-sonnet-4-6`) alongside the version-specific 4.6-vs-4.7 evidence.
- **Session-close outcome log** in `_core/project-template/.claude/skills/session-close/SKILL.md` and `.claude/skills/session-close/SKILL.md`. Appends a `## Session model setup` block (`Recommended at start / Used / Outcome`, each recording **both tier and resolved id** so the log stays comparable as concrete IDs drift) to the regenerated context file, plus a **promotion-check nudge** that flags when a newer top-tier model has been available for several sessions without the pin being re-evaluated. Empirical feedback loop for tuning the tier-resolution pins. **Lives inside the `context_refresh_files` toggle block** so disabling that toggle strips both file-generation and outcome-log coherently.
- **Canonical SESSION START prose updated** in `_core/project-template/CLAUDE.md` — the `Recommended model + effort` step now describes picking a capability tier and resolving it to a concrete `/model <id>` via the skill's pinned-incumbent rule (not newest-by-default), keeping step ordering aligned with the SKILL (the archetype match needs the planned step list as input).
- **Plan-tier tuning guidance** in canonical session-start SKILL.md — documents how Pro / Max / Team / Enterprise / API cost and 1M-context availability vary by tier (map Deep → Standard / Frugal on cost-sensitive plans); cites the [official Claude Code model config docs](https://code.claude.com/docs/en/model-config#extended-context). The canonical refers to the 1M-context variant as a capability ("your plan's 1M-context suffix"), not a literal id, so it stays version-free.
- **Memory entry: `feedback_model_default_opus_4_6`** — captures why this repo pins the Deep tier to Opus 4.6 rather than the newer 4.7 on high-judgment / long-context / multi-step-discipline sessions, sourced from [anthropics/claude-code#58369](https://github.com/anthropics/claude-code/issues/58369) evidence (project-private memory, not shipped); the rationale behind the mirror's pinned-incumbent block.
- **Deep-review CI model 4.7 → 4.8, canonical template** (PR #112). The canonical `claude.yml.template` matched the live `.github/workflows/claude.yml` deep-review `--model` bump to `claude-opus-4-8` (the live half shipped in v1.3.0, #111). Adopted as a **watched trial** per the repo's pinned-incumbent discipline — 4.8 remediates 4.7's long-context-retrieval + multi-step-instruction-following regressions at the same price. Routine review stays `claude-sonnet-4-6` (no Sonnet 4.8). Monitor the next several deep-review verdicts; revert (one-line) if it degrades.
- **Canonical review-workflow templates tokenized** (PR #116). The deep/routine `--model` in `_core/project-template/.github/workflows/claude.yml.template` and `claude-code-review.yml.template` is now a `{{REVIEW_DEEP_MODEL}}` / `{{REVIEW_ROUTINE_MODEL}}` placeholder (default-only, no bind-UI field), and the model version is dropped from each template's header comment + job display name — so a future model release edits **zero** files under `_core/project-template/`. Same staleness fix the session-start skill got, applied to the workflow templates. (The live-label de-version, the canonical placeholder-allowlist registration of the two tokens, and SETUP.md Phase 3 resolution to deliberate stable defaults — `claude-opus-4-8` deep / `claude-sonnet-4-6` routine — shipped in v1.3.0, #113/#115. Live workflows keep concrete `--model` literals.)

### Removed

- **`{{TIMEZONE}}` placeholder, canonical + bind** (PR #104). The placeholder existed solely to feed a `timeZone:` option to one hardcoded Node command in the canonical session-close skill — now obsoleted by the OS-clock-first principle. Removed from canonical `_core/project-template/.claude/skills/session-close/SKILL.md`, `SETUP.md` (placeholder mapping + JSON example + Discovery question step), `redesign/bind.jsx` ↔ `index.html` (state init, audit packet, both Field UIs, `advancedFilledCount`, discovery-copy line; Discovery preferences annotation `2 THINGS` → `1 THING`), and `.claude/BIND.md` placeholder table. (The workflow's CANONICAL-allowlist entry drop shipped in v1.3.0, #107.)

### Fixed

- **Canonical-template + rule mirrors of the v1.3.0 CI review-gate hardening** (PRs #79, #85, #92). v1.4.0 is the first tag to ship the `_core/` canonical counterparts of the two-tier review gate whose live-workflow halves shipped in v1.3.0 (detailed in [v1.3.0] § "Also shipped — CI review-gate hardening"). The mirrored items: the **two independent required status checks** (`Evaluate review outcome` + `Claude On-Demand`) and the deep-tier merge-gate fold (#83/#87 live → #85/#92 canonical); the **`Claude On-Demand` lifecycle** + fail-closed-on-Opus-error (#89/#90 live → #92 canonical); the **hardening invariants** — stale-verdict/stale-comment floors, Resolve-step terminal-state guard, `init-deep-check` self-heal POST, narrowed OIDC scope, corrected fast-path rollup expectations (#97 live → #92 canonical); and the **`🟡 Uncertainty surfaced` escalation-verdict requirement** + cascade-after-main-merge discipline + branch-verification rule (#78 live → #79 canonical). Brings the canonical `_core/project-template/.github/workflows/*.template` + `.claude/rules` into lockstep with this repo's live workflows so downstream binds inherit the full gate architecture, not just its live half. (The #99 non-reviewable terminal-state guard and #105 verdict-emoji enforcement canonical mirrors are the separate entries below / in Added, #122 / #106.)
- **Deep-trigger verdict enforcement — FAIL-CLOSED + WRONG-formats + self-check** (PR #120 live, PR #122 canonical). The routine reviewer's Step 4 trigger comment — the text the Opus deep reviewer reads as its verdict-format spec — carried only the binary rule + output spec. The routine Step 3 prompt gained the full FAIL-CLOSED enforcement warning + WRONG-formats list + pre-post self-check in v1.3.0 (#105 live / #106 canonical), but the deep-trigger comment never did. Both tiers' verdicts are parsed by the identical `grep -E "🔴|🟢" | tail -n 1` contract (routine: `Evaluate review outcome`; deep: `claude.yml`'s `Evaluate deep-tier verdict`), so the deep tier now gets the same anti-degradation guard. `claude.yml` passes no system prompt — this trigger comment is where the deep reviewer's verdict-format guidance lives, so the strengthening lands in `claude-code-review.yml`(`.template`), not `claude.yml`(`.template`). Live `.github/workflows/claude-code-review.yml` (#120, hotfix → `main`, admin-bypass on the App OIDC byte-identity trip) + canonical `_core/project-template/.github/workflows/claude-code-review.yml.template` (#122) in lockstep.
- **Canonical non-reviewable PATCH path — terminal-state guard** (PR #122). The canonical `claude-code-review.yml.template`'s `evaluate-review-outcome` non-reviewable branch PATCHed `Claude On-Demand` to `skipped` unconditionally. If a maintainer manually `@claude`-triggered a deep review on an otherwise non-reviewable PR and Opus set the check to a terminal `success`/`failure`, a routine re-run would clobber that authoritative verdict with `skipped`. Adds the same `EXISTING_STATUS`/`EXISTING_CONCLUSION` terminal-state guard the live workflow already carries (shipped v1.3.0, #99) — the canonical template was the last place still missing it (the reviewable Resolve path already had it).
- **Evaluate routine-comment selector — title-tolerant** (PR #123 live, PR #122 canonical). `evaluate-review-outcome` selected the routine verdict comment via `contains("## Code Review — <project>")` — the literal H2-heading + em-dash title. When the routine reviewer deviated (observed `**Code Review - …**` and a heading-less `Code Review — …`), the strict match missed a genuine 🟢 LGTM and the gate fail-closed on otherwise-clean PRs. The title is only a *selector key*, not a load-bearing contract like the verdict emoji, so the selector now matches the stable `Code Review` phrase scoped to `claude[bot]`. Live `.github/workflows/claude-code-review.yml` uses a project-name-anchored regex (`test("Code Review[^a-zA-Z]+claude-code-templates")`); the canonical `claude-code-review.yml.template` deliberately uses a name-independent `contains("Code Review")` so a downstream project name with regex/substring-special characters can't silently break the gate. Live #123 (hotfix → `main`, admin-bypass on the OIDC byte-identity trip) + canonical #122. Same class as the v1.3.0 verdict-emoji enforcement (#105).

### Known follow-ups

- **Issue #95** — bind-time `plan_tier` selector for the session-start ladder. Now that the matrix is **tier-valued** (Deep / Standard / Frugal) rather than carrying concrete model IDs, the selector simplifies from "rewrite the model rows" to "annotate / filter by tier per the maintainer's plan" (e.g. collapse Deep → Standard on Pro). Scoped for v1.4 / v1.5. Touches `redesign/data.jsx` + bind logic + canonical `{{PLAN_TIER}}` placeholder + 4 bundle defaults + `BIND.md` schema. Until it lands, the canonical ships a `<MAINTAINER: …>` placeholder pin table in the resolution sub-step (filled in on first bind) plus the "Tuning for your plan tier" subsection as the manual bootstrap.

## [v1.3.0] — 2026-06-03 — code_research agnostification

The `tools.code_research` slot was promised in v1.0.0 (tokensave / ast-grep / Sourcegraph / ctags / Semgrep / none / other) but the canonical templates, the hook file, and the `/find` skill hardcoded `tokensave` references. Downstream users who picked a different code-research tool got templates that referenced tools their project didn't have. This release wires the slot through end to end **and establishes the per-value-marker + tool-profile-JSON pattern as the canonical mechanism for the other four tool slots** (`precommit` / `ci` / `ai_reviewer` / `issue_tracker`) that remain hardcoded or absent in templates today.

Scope intentionally exceeded Issue #10's letter — `/find` parametrisation pulled in `/architecture-graph`, `_core/project-template/.claude/rules/token-efficiency.md`, `_core/project-template/.claude/skills/session-close/SKILL.md`'s adherence-metric section, and `_core/global-template/CLAUDE.md.additions`'s no-Explore-agents rule, because hardcoded tokensave references in any of those would have re-exposed the same surface for the next person to hit.

### Added
- **Generic hook template + per-tool profile system.** `_core/global-template/hooks/code-research-first.py.template` is the new canonical hook. `_core/global-template/hooks/code-research-profiles.json` holds per-tool profile data (display name, bypass marker, detection mode + target, command sequence bullets) for tokensave / ast-grep / Sourcegraph / ctags / Semgrep / none / custom. The bind step picks the profile matching `tools.code_research`, substitutes its placeholders into the template, and writes the result to `~/.claude/hooks/<tool>-first.py` (e.g., `tokensave-first.py`, `ast-grep-first.py`).
- **Canonical SETUP.md shipped at bind time.** The configurator now fetches `SETUP.md` from the same-origin GitHub Pages deployment when assembling the zip. If fetch fails (file:// protocol, offline, CORS), it falls back to an inline stub that captures the v1.3 contract verbatim. Both paths produce a `SETUP.md` in the downloaded archive — downstream Claude sessions never read a stale stub.
- **Atomic write contract for `~/.claude/hooks/*.py` and `~/.claude/settings.json`.** SETUP.md § Phase 7a documents the `.tmp` + `fsync` + `os.replace` pattern; a crash mid-bind cannot corrupt the user's global hook config.
- **Profile schema validation step.** SETUP.md § Phase 7a validates the resolved profile against `code-research-profiles.json`'s inline `_schema` field (required-field presence, `detection_mode` enum, `bypass_marker` regex, `detection_target` path-traversal guard) before rendering. Malformed profiles abort with a clear error.
- **Per-value toggle marker syntax.** New marker shape `<!-- TOGGLE:<slot>:<value> START/END -->` for single-select tool slots (`code_research`, `precommit`, `ci`, `ai_reviewer`, `issue_tracker`). Symmetric with the existing boolean `:off` markers — same binder logic, parameterized by what to match against. Documented in TOGGLES.md § "Per-value markers for tool slots".
- **`{{TOOLS_<SLOT>_NAME}}`, `{{TOOLS_<SLOT>_URL}}`, `{{TOOLS_CODE_RESEARCH_BYPASS_MARKER}}` placeholders.** Substituted at bind time from the configurator's `tools.<slot>` selection + the hook profile JSON. Documented in SETUP.md § Phase 3 step 2.

### Changed
- **`/find` skill parametrised (closes issue #10).** Canonical `_core/project-template/.claude/skills/find/SKILL.md` now ships seven per-tool blocks (tokensave / ast-grep / Sourcegraph / ctags / Semgrep / none / custom); the bind step keeps only the block matching `tools.code_research`. Each block is self-contained: sequence + reporting + why-this-exists. Shared fallback + citation prose uses `{{TOOLS_CODE_RESEARCH_NAME}}` placeholders.
- **`/architecture-graph` skill parametrised.** Generation step 1 (enumerate boundaries) and Refresh step 2 (diff against code reality) carry per-tool blocks; the bind step resolves to the chosen tool's primitive.
- **`_core/project-template/CLAUDE.md` "BEFORE ANY CODE RESEARCH" + "TOKENSAVE ENTRY POINT" sections agnostified.** The two sections now reference `{{TOOLS_CODE_RESEARCH_NAME}}` and delegate per-tool command shapes to `/find`. The "TOKENSAVE ENTRY POINT" heading renamed to "CODE-RESEARCH ENTRY POINT".
- **`_core/project-template/.claude/rules/token-efficiency.md` "Read before writing" rule** simplified to "invoke `/find` first," delegating per-tool sequence to the skill. The boolean "If tokensave is installed / Otherwise" branch is gone.
- **`_core/project-template/.claude/skills/session-close/SKILL.md` Tokensave-adherence section** generalised to "Code-research adherence metric" — counts calls matching the chosen tool's primitive shape vs Grep/Glob fallbacks. Per-tool counting heuristic via `<!-- TOGGLE:code_research:<value> START/END -->` blocks.
- **`_core/global-template/CLAUDE.md.additions` rule heading** renamed from "No Explore Agents When Tokensave Is Available" to "No Explore Agents When the Project's Code-Research Tool Is Available". Per-tool guidance via `:code_research:<value>` blocks; the tokensave-specific tool list moved inside the `:tokensave` block.
- **`_core/global-template/README.md` verify question** rephrased from "tokensave-first rule" to "no-Explore-agents-for-code-research rule".
- **Configurator UI blurbs (index.html + redesign/data.jsx + index.legacy.html).** The `tokensave_entry_point` toggle's label, controls, and blurb fields now describe the agnostic semantics. The toggle ID is preserved (legacy — see "Known follow-ups" below).
- **Manifest entries** (index.legacy.html) updated: ships `code-research-first.py.template` + `code-research-profiles.json` instead of the old hand-coded `tokensave-first.py`.

### Removed
- **`_core/global-template/hooks/tokensave-first.py`** (orphan after the template+profile system supersedes it). The bind step renders the equivalent file from the template + tokensave profile.

### Also shipped — CI review-gate hardening + workflow maintenance (accumulated on `main` since v1.2.1)

The v1.3.0 tag is cut from `main`, which accrued these hotfixes during the v1.3.0 development window. They are documented here so the changelog matches what the tag ships. Where an item also has a **canonical-template** counterpart, that counterpart landed on `develop` only and ships in v1.4.0 (the mirror PR is cited inline per item) — **only the live-workflow half is in v1.3.0.**

**Two-tier review gate matured to its Checks-API architecture:**
- **Deep-tier verdict folded into the merge gate** (#83), then reframed as **two independent required status checks on the PR HEAD SHA via the Checks API** (#87) — `Evaluate review outcome` (routine) AND `Claude On-Demand` (deep), ANDed for merge.
- **`Claude On-Demand` lifecycle** walks `in_progress → skipped / success / failure` (#90); **fail-closed when Opus errors** without posting a verdict comment (#89).
- **Hardening invariants** (#97): stale-verdict floor on the routine gate, stale-comment floor on the deep-tier gate, terminal-state guard on the Resolve step, self-heal POST for `init-deep-check` failures. Plus a **terminal-state guard on the non-reviewable PATCH path** (#99).
- **`🟡 Uncertainty surfaced` section required in escalating verdicts** (#78).
- **`code_research` pre-screen placeholders registered in the canonical allowlist** (#76) — the live-workflow half of this release's headline feature.

**Reviewer-prompt + model maintenance (live-workflow half only):**
- **Routine reviewer prompt — FAIL-CLOSED verdict-emoji enforcement** (#105): the `Evaluate` parser is strict (`grep -E "🔴|🟢" | tail -n 1`), so bare `LGTM` is treated as a missing verdict. Added a WRONG-formats list (bare `LGTM`, wrong emoji, missing `— must fix` suffix) + a pre-post self-check. _(Canonical-template mirror: v1.4.0, #106.)_
- **On-demand deep-review model bumped Opus 4.7 → 4.8** in live `claude.yml` (#111), adopted as a watched trial. _(Canonical `claude.yml.template` mirror: v1.4.0, #112.)_
- **Review-workflow live labels de-versioned + placeholder tokens registered** (#113, #115): `REVIEW_DEEP_MODEL` / `REVIEW_ROUTINE_MODEL` / `STACK_COMMANDS_ALLOWLIST` added to the canonical placeholder allowlist; SETUP.md Phase 3 resolves the review-model tokens to deliberate stable defaults (`claude-opus-4-8` deep / `claude-sonnet-4-6` routine). Live `--model` literals stay concrete. _(Canonical template tokenization: v1.4.0, #116.)_
- **Orphaned `'TIMEZONE'` entry dropped from the canonical placeholder allowlist** (#107). _(Full end-to-end `{{TIMEZONE}}` removal across canonical templates + bind UI: v1.4.0, #104.)_

### Migration

**If you do NOT re-bind, nothing changes for you.** Your existing `~/.claude/hooks/tokensave-first.py` (hand-installed or installed by a prior bind) keeps working unchanged. The v1.3.0 patch updates only the canonical templates in this repo; nothing on your machine is touched until you re-run setup.

**To pick up the parametrised templates on an existing v1.2.1 bind:**
1. Re-download the configurator zip from https://starfoxcom.github.io/claude-code-templates/ with the same bundle + same `tools.code_research` value you previously chose.
2. Unzip at your project root (overwriting the prior `claude-code-templates/` folder is fine).
3. Paste the new `PASTE-TO-CLAUDE.md` content into Claude Code. Claude reads the bundled (or fetched) `SETUP.md`, walks through Phase 1 → Phase 7a, regenerates `.claude/skills/` + hook + CLAUDE.md sections against the new canonical.
4. The bind step asks before overwriting any file whose content diverges from the rendered output — your hand-edits in `~/.claude/hooks/tokensave-first.py` are preserved on a "no" answer.

**To switch tools** (e.g., from `tokensave` to `ast-grep`):
1. Re-run setup as above but pick the new `tools.code_research` value in the configurator UI.
2. The bind step:
   - Computes the new profile (`ast-grep` → `filename_basename: "ast-grep-first"`).
   - Renders the new `~/.claude/hooks/ast-grep-first.py`.
   - Adds the new matcher entry to `~/.claude/settings.json` (atomic write via `.tmp` + `os.replace` — never corrupts the file mid-write).
   - Detects the orphan `tokensave-first.py` entry, asks before removing it + deleting the file.
   - Re-resolves CLAUDE.md / `/find` / `/architecture-graph` / session-close adherence sections against `ast-grep` (per-tool blocks).
   - Updates the global CLAUDE.md additions section block.

**To switch to `none`** (no enforcement hook): pick `tools.code_research: "none"` and `tokensave_entry_point: false`. The bind step still runs the orphan cleanup — your stale `tokensave-first.py` registration is removed.

**Hook is advisory, not a security boundary** — it fails open on malformed input and unknown profile fields. Don't rely on it for sandboxing; rely on it for Claude-discipline.

### Known follow-ups (with target releases)

Consolidates open items from v1.0.0 / v1.1.0 / v1.2.x follow-ups + new items introduced in v1.3.0. Target versions reflect session-paced sequencing (AI does the code; user manages scope + design decisions); see the v1.3.0 roadmap conversation for rationale.

**v1.3.1 — patch**
- **`tokensave_entry_point` toggle rename to `code_research_first`** with backward-compat alias resolution (per `developer_branch`/`default_branch` precedent). Alias accepts the legacy name so existing bound projects keep working; future binds emit the new canonical. Shape pre-committed in SETUP.md Phase 1 step 4 — execution is mechanical.

**v1.4.0 — minor**
- **Extend per-value marker + tool-profile pattern to the `precommit` slot** (lefthook / husky / pre-commit / simple-git-hooks / none / Other). First additional slot using the v1.3.0-established pattern; derisks subsequent slot wirings + Audit mode (v1.5.0). Pattern documented in TOGGLES.md § "Adding a new tool slot".
- **Per-tool MCP server / CLI installation guidance.** The hook template assumes the chosen tool is already installed; doesn't install it. The setup summary should include a "to install `<tool>`: see `<url>`" hint sourced from each profile's `url` field. Trivial polish; bundles naturally with v1.4.0 since the precommit slot wiring also surfaces install hints.

**v1.5.0 — minor**
- **Audit/Optimize mode** (issue #3 — tracked since v1.2.1). New third SETUP mode (alongside Manual + Discovery) that reads existing `.claude/BIND.md` + project state, diffs against current templates, surfaces drift + proposes deltas. Heavy enough to be its own release. Needs a design decision before code: what's the user-facing trigger (re-paste bootstrap brief with `mode: "audit"`? Separate paste? Auto-detect from `.claude/BIND.md` presence?).

**v1.6.0 — minor**
- **Extend per-value markers + tool profiles to the `ci` slot** (GitHub Actions / GitLab CI / CircleCI / Jenkins / Buildkite / none / Other). Heavier than precommit because CI YAMLs differ substantially per vendor — needs per-tool workflow template files, not just per-value blocks. Design decision: ship full YAML translations for non-GitHub-Actions vendors, or stub them with a "translate this GH Actions workflow yourself" pointer?

**v1.7.0 — minor**
- **Telemetry Stop hook** (issue #4 — tracked since v1.2.1). Opt-in `~/.claude/hooks/telemetry-stop.py` writing session metadata. Design decision: local-file-only (privacy-safe default) vs also opt-in remote endpoint? Complements community-metrics path (v1.9.0).

**v1.8.0 — minor**
- **Extend per-value markers to the `ai_reviewer` + `issue_tracker` slots** (Claude / CodeRabbit / Bito / Sourcery / Codium / none / Other; GitHub / Linear / Jira / Notion / Shortcut / none / Other). Both are lower-priority — most users stick with the catalog defaults (Claude + GitHub) — wire for completeness and to close out the "all 4 remaining slots" backlog from v1.0.0's "Tool slot template wiring" entry.
- **'I want them all' bundle bypass** (issue #5 — tracked since v1.2.1). Configurator-level: add a "bypass bundle defaults — every toggle ON" mode with toggle-conflict detection. Bundles cleanly with the final slot wirings since it also touches the configurator UI.

**v1.9.0 — minor**
- **Community metrics aggregate** (issue #2 — tracked since v1.1.0). Opt-in, anonymized, PR-submitted before/after metrics. Heavy design conversation needed before code: what's collected, where it's submitted (GH issue? GH discussions? dedicated repo?), privacy review, schema versioning.

**v1.9.1 or later — patch**
- **`manifest.json` build script** (tracked since v1.1.0). `tools/build-manifest.py` autogenerates the resolved + source manifests from the repo tree on every commit; CI integration. Tooling polish — doesn't change product surface.

**v2.0.0 — major**
- **Drop the `tokensave_entry_point` alias** entirely. Time-gated, not effort-gated — wait until enough minor releases have shipped with the alias that judged-sufficient migration time has passed. No current driver.

**Out-of-band (not SemVer-versioned for the public toolkit)**
- **Routine + deep review workflows installation in this repo** (issue #1 — tracked since v1.2.1). Self-hosting CI that mirrors what the templates already ship to downstream users. Per the `workflow-changes-are-hotfixes` discipline, branches from `main` as `hotfix/install-workflows`. Lands any time independent of the public-toolkit version cadence.

### Versioning policy
- **Minor** release per the SemVer rules: wires an existing v1.0.0 promise (`tools.code_research` slot) through the canonical templates end-to-end, adds the per-value marker syntax + tool-profile JSON pattern, no toggle catalog renames / bundle key renames / manifest schema breaking changes. Downstream binds at v1.2.1 keep working — re-fetch templates to pick up the parametrised skills + hook profile system. Existing `tools.code_research: "tokensave"` users get an equivalent hook at the same filename path.
- **New configurator contract:** every `TOOL_SLOTS[<slot>].options[<i>]` entry now carries a `key` field (lowercase, profile-lookup-safe; falls back to `name.toLowerCase()` for compat). Third-party forks adding options to any tool slot MUST set `key` explicitly — `buildManifest()` emits `key` not `name` into `tools.<slot>`. This is additive (existing options keep working via the fallback) but contributors should set `key` going forward.

---

## [v1.2.1] — 2026-05-20

Security patch on top of v1.2.0. Closes a false-green gate vulnerability introduced when v1.2.0 removed the verdict timestamp cutoffs. No user-visible UI changes; no contract changes; templates-only consumers and the live gate both get the corrected mechanism.

### Security
- **HEAD-SHA verdict correlation closes false-green gate vulnerability.** v1.2.0 removed the timestamp cutoff from both verdict-read pipelines on the assumption that `cancel-in-progress: true` + `| last` + `--paginate` provided sufficient structural prevention of stale-verdict pickup. The reasoning covered the in-flight race case but missed the failure case: `cancel-in-progress` only cancels in-flight runs — it cannot un-post a verdict that an earlier completed run already wrote to the PR.

  **Attack path that shipped in v1.2.0:**
  1. Push A clean → routine review fires → 🟢 verdict posted.
  2. Push B: malicious `_core/` change + any trivial workflow-file touch (one-line comment edit).
  3. Push B's run hits `Workflow validation failed` — the Anthropic Claude Code GitHub App's OIDC token exchange refuses to authenticate when workflow files differ between the PR head and the default branch. This is **expected and documented** behavior for workflow-touching PRs (see `_core/project-template/.claude/rules/review-tiers.md` § "Workflow-touching PRs require admin-bypass").
  4. The action exits without posting any verdict comment. `Evaluate review outcome` still runs (`if: always()`), reads PR comments via `gh api --paginate | jq | last` → returns Push A's 🟢.
  5. Gate exits 0. Required-status-check passes. The maintainer's only remaining gate is manual approval — a false-green that LOOKS like an AI review pass can bypass scrutiny.

  **Fix.** Filter verdict comments by `created_at >= floor`, where `floor = min(.workflow_runs[].run_started_at)` across all workflow runs at the PR's current HEAD SHA. Mechanism:
  - Each evaluate job captures HEAD SHA (`github.event.pull_request.head.sha` for the routine gate, via the PR API for `claude.yml`'s `issue_comment`-fired deep gate).
  - Queries `/actions/runs?head_sha=$HEAD_SHA&per_page=100` with `--paginate`, computes the floor as `min(.workflow_runs[].run_started_at)`.
  - Filters the issue-comments query with `select(.created_at >= $floor)`.
  - Push A's verdict was posted under HEAD SHA A. The `actions/runs?head_sha=B` query doesn't include Run A. The floor is Run B's `run_started_at`. Push A's verdict (`created_at < floor`) is correctly rejected. Gate exits 1 with "No review comment found at or after HEAD-SHA floor". Merge blocked.

  **HEAD-SHA over `$GITHUB_RUN_ID`-based correlation:** generalises to multi-tier reads where the verdict is posted by a different workflow run than the one running the gate (e.g., a deep-tier fold-in pattern where the routine gate's evaluate step reads the deep verdict). Architectural-fit improvement caught by [GameProject's v1.2.0 port (PR #139)](https://github.com/starfoxcom/GameProject/pull/139) and cross-ported back here. Bidirectional cross-pollination steady-state.

  **Affected files** (live + canonical templates in lockstep):
  - `.github/workflows/claude-code-review.yml`
  - `.github/workflows/claude.yml`
  - `_core/project-template/.github/workflows/claude-code-review.yml.template`
  - `_core/project-template/.github/workflows/claude.yml.template`

  Each evaluate job gains `actions: read` permission for the `actions/runs` API query.

### Versioning policy
- **Patch** release per the SemVer rules: security fix to the gate mechanism, no toggle catalog / bundle keys / manifest schema / SETUP.md contract changes. Downstream binds existing at v1.2.0 should re-fetch templates to pick up the corrected gate.

---

## [v1.2.0] — 2026-05-20

CI hardening + canonical-template parity. The routine + deep review workflows reach their final hardened shape; the templates that ship to downstream binds catch up to that shape. Configurator branch-field rename closes a Gitflow incoherence bug. No user-visible UI rework — the configurator's form layout shifts but the contract is the same.

### Added
- **Substantive Python pre-screen on routine review.** `claude-code-review.yml`'s `Pre-screen PR diff` step now runs six deterministic checks before Sonnet sees the diff: toggle-marker balance (every `<!-- TOGGLE:name START -->` has a matching END in the same file), placeholder validation (every `{{NAME}}` in `_core/project-template/**` is in the canonical SETUP-resolvable set), AI-attribution scan (regex-based, applies to added lines only), JSX/HTML parity (`redesign/*.jsx` touched without `index.html` in the diff is a warning), file categorization (architecture-critical vs docs vs other code), and deep-trigger surface detection. Sonnet trusts the pre-screen and spends turns on judgment work — not re-discovering grep-able patterns. The `Bash(gh *),Read` action allowlist is sized exactly for this contract.
- **Triage blast-radius coverage.** The reviewable-files regex now catches `\.template$`, `^_core/` (rules, skills, templates), `\.additions$` (CLAUDE.md additions), and `/bundle\.toggles\.md$`. High-blast-radius non-code changes no longer slip past the routine review.
- **Task-tracking discipline with multi-PR pattern.** `_core/project-template/CLAUDE.md` documents the `TaskCreate` / `TaskUpdate({ addBlockedBy: [...] })` pattern for sessions with 3+ discrete work items. **Multi-PR workstreams** (hotfix cascades, large refactors split for review) create one task per PR up-front and chain dependencies via `addBlockedBy` so the task list mirrors the merge order — treating a 10-PR chain as ad-hoc work burns hours on out-of-sequence routing.

### Changed
- **Verdict timestamp cutoffs removed** (PR #62). Both `claude-code-review.yml` (25-min) and `claude.yml` (10-min) dropped the `select(.created_at >= $cutoff)` filter from their verdict-read `jq` pipelines. The original rationale held for the in-flight race case the cutoff was originally addressing (a slow Sonnet run on a large `_core/` diff creeping toward the 25-min cap and silently fail-red'ing the gate). **It missed the workflow-validation-failure case**: a later push that posts no verdict at all causes `| last` to fall back to a prior push's verdict, producing a false-green on the required gate. **v1.2.1 corrects this** with HEAD-SHA verdict correlation — see the v1.2.1 `### Security` entry for the full attack path and the floor-based fix. Canonical templates at `_core/project-template/.github/workflows/*.template` were cutoff-stripped here in v1.2.0; v1.2.1 brings the HEAD-SHA floor to all four files in lockstep.
- **Canonical workflow templates updated to live shape.** `_core/project-template/.github/workflows/{claude-code-review.yml.template, claude.yml.template}` now mirror the live workflows' v1.2.0 form — substantive Python pre-screen, two-job structure (`triage` + `evaluate-review-outcome`), SHA-pinned `claude-code-action@8c196b2f`, `--paginate` on verdict reads. As shipped in v1.2.0, the verdict reads used `| last` with no temporal filter; v1.2.1 added the HEAD-SHA floor to close the false-green gap described above. Downstream binds get the same gate this repo dogfoods.
- **`claude.yml` cleanup.** Removed the `issues:` trigger (the deep tier fires on PR comments only). Bot-loop guard switched from `contains` to `startsWith` on the `Claude Code is working` filter — `contains` rejected legitimate escalation comments that quoted the phrase later in the body, silently blocking the deep tier from firing on PRs that needed it. Added `allowed_bots: "claude"` to opt routine→deep escalations into the bot-trigger path explicitly. Advisory completion-evaluator step retained but corrected.
- **`--paginate` on both `gh api` verdict reads.** Without `--paginate`, PRs with >30 existing comments would put the verdict comment on a later page; the routine gate would silently fail-red and the deep tier's advisory gate would silently pass when a real 🔴 needed to surface.
- **AI-attribution scanner comment de-self-reference.** The pre-screen scanner's docstring previously reproduced the regex patterns from `ai_pats`, causing the scanner to flag itself on every workflow-file edit. Comment is now structural (points at `ai_pats` below); regexes remain the single source of truth.
- **`jq` constraint documented in `token-efficiency.md`.** Background-shell environments may not have the external `jq` binary (absent on Windows Git Bash, stripped-down containers; present on `ubuntu-latest` runners and most devcontainers). The canonical polling snippet uses `gh`'s built-in `--jq` flag instead, with a `python3 -c` fallback noted.
- **Template placeholder rename: `{{DEFAULT_BRANCH}}` → `{{DEV_BRANCH}}`** (#14). The old name collided with GitHub's UI "default branch" concept — the template meant "the dev integration branch where day-to-day work targets" (`develop` for Gitflow, `main` for trunk-based). `SETUP.md` retains a backwards-compat shim that accepts `developer_branch` / `default_branch` in older manifests with a warning.
- **Configurator form: branch fields simplified** (#14). The previous three-field setup ("Default branch" + "Developer branch" + optional "Production branch" override) collapsed into two clearer fields:
  - **Main branch** (required) — production / release branch. Tagged versions live here. Default `main`.
  - **Dev branch** (Gitflow only) — where day-to-day work targets and PRs base from. Default `develop`. Hidden when Branching model = Trunk-based.

  State variables renamed in `index.html` + `redesign/bind.jsx`: `default_branch` removed, `developer_branch` → `dev_branch`. Manifest schema emits `main_branch` + `dev_branch`.

### Fixed
- **Configurator produced incoherent binds for Gitflow projects** (#14). Bundle 2 (OSS, Gitflow) rules said "branch from develop / PR to develop", but the configurator's `default_branch` field carried the release-branch value and `SETUP.md` substituted `{{DEFAULT_BRANCH}}` from it — resolved skills said "PR to main" while rules said "PR to develop". Fixed by the rename + UI restructure above.
- **Session-start now reads the CONTEXT handoff file** (#9). The template's session-close skill writes `{{PROJECT_NAME_UPPER}}-CONTEXT_*.md` but session-start was ignoring it — the read/write loop was broken on the read side. Gated by `context_refresh_files: true` (OSS bundle default).
- **`index.html` `paths-ignore` toggle blurb wording** (PR #60). Mismatched description corrected; `redesign/bind.jsx` source updated to keep parity with the inlined HTML.
- **`.tokensave/` properly ignored.** Was creating phantom unstaged files in every clean checkout before the `.gitignore` update landed.

### Self-bind
- **Repo now self-bound** (#12). `.claude/skills/{session-start,session-close,find,architecture-graph}/SKILL.md` resolved from `_core/project-template/.claude/skills/` per `bundles/2-multi-dev-oss/bundle.toggles.md` + Discovery-mode resolution for null toggles. `.claude/BIND.md` documents the audit trail. The templates' own project finally dogfoods itself.

### Known follow-ups
- **Routine + deep review workflows installation in this repo** (issue #1). The canonical workflows live at `_core/project-template/.github/workflows/`, but this repo's `.github/workflows/` carries hand-authored variants. A consolidation pass to replace them with the canonical templates rendered against this project's placeholders is roadmap.
- **`/find` skill parametrisation** (issue #10). Currently names tokensave explicitly; should read `tools.code_research.name` from the bound config.
- **`'I want them all'` bundle bypass** (issue #5). Bundle bypass + toggle-conflict detection.
- **Audit/Optimize mode** (issue #3). Third mode for analyzing existing setup.
- **Telemetry Stop hook** (issue #4). Opt-in session metadata capture.
- **Community metrics** (issue #2). Opt-in, anonymised, PR-submitted before/after metrics aggregate.

---

## [v1.1.0] — 2026-05-16

UI redesign. Same configurator contract, new shell. React + Babel via pinned CDN; preserves the no-build-step deploy pattern.

### Added
- **React-based UI shell.** `index.html` now renders via React 18.3.1 + ReactDOM 18.3.1 (UMD, production builds) loaded from `unpkg.com` with `integrity` SHA-384 hashes and `crossorigin="anonymous"`. JSX is transpiled in-browser via `@babel/standalone@7.29.0` (same pinning + SRI). All four CDN scripts are version-pinned and SRI-attested; nothing is fetched at "latest" or unpinned.
- **`redesign/` dev source.** Nine `.jsx` modules (`data`, `tweaks-panel`, `bind`, `compare`, `toggles`, `howbinds`, `receipts`, `about`, `app`) plus a `redesign/index.html` dev shell. Each module is the un-bundled equivalent of a `<script type="text/babel" data-component="…">` block in the production `index.html`. Edit a single module during iteration; the bundled output mirrors the same code path.
- **Module markers.** Each inlined block in `index.html` is preceded by `<!-- ==== redesign/<filename>.jsx ==== -->` and tagged with `data-component="…"`. Grep for either to find any component in the single-file output.
- **Six folios.** I · Bind, II · Compare, III · Toggles, IV · How it binds, V · Receipts, VI · About. Folio V (Receipts) is fully baked from `_data/receipts_analysis.json` — 143 sessions across 36 days, with the four canonical receipts (abandoned-PR retros, largest-single-session, highest-tool-error, worst-day) surfaced.
- **Tweaks panel.** Dev-only sidebar surface exposing radius + accent-hue sliders. Gated behind the host's `tweaks` toggle; never shown to end users by default.
- **`index.legacy.html`.** The v1.0.0 landing page is preserved at the repo root as a fallback. GitHub Pages serves it at `/legacy.html` for use during any v1.1.0 deploy issue.

### Changed
- **JSZip CDN.** Switched from `cdn.jsdelivr.net` (v1.0.0) to `cdnjs.cloudflare.com` (v1.1.0) for JSZip 3.10.1, and added SRI `sha512-…` + `crossorigin="anonymous"` to the lazy-loaded script tag. Both providers are reputable; cdnjs aligned with the chosen SRI hash. v1.0.0 did not ship SRI on the JSZip include — adding it for v1.1.0 closes a small supply-chain hole.
- **Font stack.** Geist (v1.0.0) → Space Grotesk + Inter Tight + JetBrains Mono (v1.1.0). All Google Fonts; preconnect hints in `<head>` for both `fonts.googleapis.com` and `fonts.gstatic.com`.
- **Toggle catalog.** Now 36 toggles in 7 groups (was 32 in 6 groups). The data layer is canonical: any change here flows to every consuming view. Bundle defaults preserved across overlap.

### Fixed
- **Discovery-mode toggle promotion.** v1.0.0 promoted universally-off toggles (e.g. `clean_room_rule`, `dod_devlog_step`) to `ask` in the manifest when Discovery mode was active. The first cut of the redesign hid the toggles UI in Discovery but skipped the manifest-side promotion logic. Restored in `buildManifest()` so the contract the UI promises ("5 universally-off toggles will be promoted to ASK in Discovery") is what actually lands in the downloaded `manifest.json`.

### Versioning policy unchanged
- **Major** (`v1 → v2`): breaking change to the toggle catalog, the bundle keys, the manifest schema, or the SETUP.md contract.
- **Minor** (`v1.0 → v1.1`): new bundle, new toggle, new tool slot, new UI capability — additive, fully backward-compatible. ← **this release**
- **Patch** (`v1.0.0 → v1.0.1`): bug fixes, copy edits, design polish without behavior change.

### Known follow-ups
- **Community metrics (issue #2).** Opt-in, anonymised, PR-submitted before/after metrics aggregate. Tracked for v1.2.
- **`manifest.json` build script.** Still hand-curated; auto-generation from the repo tree is roadmap.
- **`/find` skill parametrisation.** Currently names tokensave explicitly; should read `tools.code_research.name` from the bound config.

---

## [v1.0.0] — 2026-05-15

First public release. Toggle-driven configurator, in-browser bind generator, GitHub Pages deployment, full self-application.

### Added
- **In-browser bind-volume generator.** `index.html` assembles a downloadable zip via JSZip, applies `<!-- TOGGLE:key START/END -->` filtering inline, and produces `claude-code-templates-<bundle>-v1.0.0.zip` directly. Two manifests: **resolved** (manual mode, ready-to-commit) and **source** (discovery mode, full templates + `bundle.json` + `DISCOVERY-PROMPT.md` for Claude to read).
- **Modern app aesthetic.** OKLCH color system with dark default + light mirror, layered shades for depth (5 background tiers), Geist (sans + mono), 0.25rem spacing scale, smooth motion. Theme toggle persists.
- **Responsive layout.** Mobile-first single-column at < 640px; bundle grid 2-up at 560px; sidebar nav at 1024px; bundle grid 4-up at 1180px.
- **Discovery mode.** Pick a bundle as the baseline; Claude infers project metadata + non-default toggle overrides by inspecting the repo. Universally-off toggles (specialised rules like `clean_room_rule`, `dod_devlog_step`) are promoted to *ask* in Discovery so Claude evaluates them against your context. No `git clone` required — the discovery zip ships full source templates.
- **Tool slot abstraction.** Five user-pluggable slots in the configurator: `code_research` (tokensave / ast-grep / Sourcegraph / ctags / Semgrep / none / other), `precommit` (lefthook / husky / pre-commit / simple-git-hooks / none / other), `ci` (GitHub Actions / GitLab CI / CircleCI / Jenkins / Buildkite / none / other), `ai_reviewer` (Claude / CodeRabbit / Bito / Sourcery / Codium / none / other), `issue_tracker` (GitHub / Linear / Jira / Notion / Shortcut / none / other). Each slot has an "Other (specify)" escape hatch. Rule files reference these names at bind time so the templates don't lock users into one vendor.
- **`VERSION` file** at repo root. Discoverable from inside any unzipped bundle.
- **Public-facing `README.md`, `LICENSE` (MIT), `CONTRIBUTING.md`, `CHANGELOG.md`.**
- **GitHub Pages deployment** via `.github/workflows/pages.yml` at `https://starfoxcom.github.io/claude-code-templates/`.
- **Self-application.** Project root `CLAUDE.md` + `.claude/settings.local.json`; references canonical rules in `_core/project-template/.claude/rules/` rather than duplicating them.

### Changed
- **`tokensave-first.py` hook** rewritten to be Python 3.5+ compatible. The previous `pathlib.Path | None` PEP 604 union syntax required Python 3.10+ and silently crashed on Windows machines where `py` resolved to 3.9 — leaving enforcement inert despite the hook firing.
- **Hook install path documented as global-only** in `_core/global-template/hooks/tokensave-first.py` and `_core/project-template/CLAUDE.md`. Project-local installation triggers a tokensave template-inheritance bug that corrupts settings on every Stop event.
- **Modified-toggle indicator** clears when the user cycles a toggle back to its bundle default (previously stuck on after first change).
- **Step order:** the Discovery panel now sits *after* the Bundle picker — the user picks the bundle first (which becomes the discovery baseline), then sees what's skipped.

### Removed
- `START-HERE.html` — superseded by `index.html`.

### Fixed
- The hook traceback that surfaced as `PreToolUse:Bash hook error — Failed with non-blocking status code` in Claude Code sessions on Windows.

### Known follow-ups
- **Tool slot template wiring.** The data layer ships in v1.0.0; full per-tool template variants (e.g. GitLab CI YAMLs, husky configs, Linear issue templates) land iteratively. Claude adapts at bind time using the chosen slot names; for known tools the canonical templates ship; for "other / custom" Claude asks during apply.
- **`manifest.json` build script.** The bundler currently uses a hand-curated fallback manifest. A `tools/build-manifest.py` script that auto-generates `manifest.resolved.json` and `manifest.source.json` from the repo tree on every commit is roadmap.
- **`/find` skill parametrisation.** The skill currently names tokensave explicitly. It should read `tools.code_research.name` from the bound config and use that.
