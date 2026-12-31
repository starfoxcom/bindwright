# Global template: merge into `~/.claude/`

These files live OUTSIDE your project repo, in your home Claude config. They apply to **every** Claude Code session on your machine, not just this project.

## Files in this folder

```
global-template/
├── README.md                              # (this file)
├── CLAUDE.md.additions                    # Append to ~/.claude/CLAUDE.md
├── memory-template/
│   └── MEMORY.md                          # Empty index; copy to the per-project memory dir
├── agents/
│   └── builder.md                         # Agent that writes code from a short brief
├── hooks/
│   ├── browser-leftovers.py               # SessionStart hook that finds browser profiles sessions left behind
│   ├── code-research-first.py.template    # Generic PreToolUse hook (rendered at bind time)
│   ├── code-research-profiles.json        # Per-tool profiles consumed by the renderer
│   ├── private-words.py                   # PreToolUse and PostToolUse hook that keeps listed words out of public repos
│   ├── private_words/                     # Its modules: the word reader, the write finder, the repo lookups, the plans
│   ├── push-guard.py                      # PreToolUse hook that blocks ordinary force pushes
│   ├── tool-rules.py                      # PreToolUse hook that refuses shell patterns sessions drift back to
│   ├── no-ai-attribution.py               # PreToolUse hook that blocks AI attribution in commits and PRs
│   ├── no_ai_attribution/                 # Its modules: the shell reader, the file reader, the hook routes
│   ├── reply-style.py                     # UserPromptSubmit, PostToolUse and Stop hook that restates the reply style
│   ├── session-title.py                   # SessionStart and UserPromptSubmit hook that names each session
│   └── update-notice.py                   # SessionStart hook that says when a newer wrights plugin is out
├── mods/                                  # Optional function-hook plugins; mods/README.md lists each one
└── output-styles/
    ├── straight-talk.md                   # The Straight Talk reply style
    └── straight-talk.retired.json         # Fingerprints of its past versions, for updates
```

---

## 1. Merge `CLAUDE.md.additions` into `~/.claude/CLAUDE.md`

`~/.claude/CLAUDE.md` is your private global instruction file. Claude Code loads it into every session as system context. If you don't have one yet, just `cp CLAUDE.md.additions ~/.claude/CLAUDE.md`.

If you DO have one, append the contents of `CLAUDE.md.additions` (or have Claude do it during SETUP: it checks for conflicts and asks before overwriting).

The additions include:

- **No-Explore-agents-for-code-research rule**: overrides any skill recommendation to use `Agent(subagent_type=Explore)` for code research when the project's chosen code-research tool (`tools.code_research`: findwright / none / custom) is available. Hard rule, no exceptions; per-tool guidance lives in the relevant `:code_research:<tool>` blocks within `CLAUDE.md.additions`.

These are project-agnostic: they're useful for any project, which is why they live in the global config.

---

## 2. Set up the memory system

The per-project memory home is:

```
~/.claude/projects/<project-slug>/memory/
```

where `<project-slug>` is what Claude Code auto-derives from your project's working-directory path (you can find it via `~/.claude/projects/`).

After SETUP determines the slug:

1. Copy `memory-template/MEMORY.md` to `~/.claude/projects/<project-slug>/memory/MEMORY.md` (if it doesn't already exist).
2. The memory types, when to save each and the body structure come from Claude Code's own memory instructions; the project's `CLAUDE.md` adds the `written:` and `source:` fields each entry carries.

Claude will start populating memory entries during your normal sessions; you don't need to pre-fill anything beyond the empty MEMORY.md index.

---

## 3. Install the code-research-first hook (optional, recommended)

`hooks/code-research-profiles.json` holds one profile per code-research tool: how to install it, how to wire it into Claude Code, how to index a project, and who redirects `Grep`/`Glob`/`Bash` searches to it. Its keys match the engine's tool list (`engine/model.js`), and a test keeps the two in step.

| Key | Tool | Search redirect |
|---|---|---|
| `findwright` | FindWright | FindWright's own hook, which `/findwright:setup` offers |
| `none` | (no tool) | none |
| `custom` | a tool you name | this hook, as a stub; detection looks for the tool's CLI on PATH |

This hook is installed only for profiles whose `hook.source` is `bindwright`. It is registered in `~/.claude/settings.json` under `hooks.PreToolUse`, so it intercepts `Grep`/`Glob`/`Bash` calls and routes Claude through the tool first.

**Manual install:** substitute the six placeholders in `hooks/code-research-first.py.template` against your tool's profile, save it, and register it in `~/.claude/settings.json`. **Worked example for a custom tool named `mygraph`** (a made-up name; substitute your own tool, index folder and commands):

1. Read `hooks/code-research-profiles.json` and copy the `custom` entry's `hook` object. Write your own `sequence_bullets` (a multi-line string with embedded `\n`s) for step 3, replacing the stub bullets with your tool's lookup commands. Do not shorten the bullets; the rendered hook prints them on every block.

2. Copy `hooks/code-research-first.py.template` to `~/.claude/hooks/mygraph-first.py` (the profile's `filename_basename` plus `.py`; expand `~` to your real home path. Windows: `C:/Users/<name>/.claude/hooks/...`, POSIX: `/home/<name>/.claude/hooks/...`).

3. Substitute these SIX placeholders (every occurrence; case-sensitive):
   - `{{TOOLS_CODE_RESEARCH_NAME}}` → `MyGraph` (the DISPLAY_NAME line wraps it as `"MyGraph"`, a Python string literal)
   - `{{TOOLS_CODE_RESEARCH_NAME_KEBAB}}` → `mygraph`
   - `{{TOOLS_CODE_RESEARCH_BYPASS_MARKER}}` → `RESEARCH_BYPASS:`
   - `{{TOOLS_CODE_RESEARCH_DETECTION_MODE}}` → `walk_up`
   - `{{TOOLS_CODE_RESEARCH_DETECTION_TARGET}}` → `.mygraph/mygraph.db`
   - `{{TOOLS_CODE_RESEARCH_SEQUENCE_BULLETS}}` → your bullets from step 1 (the JSON-decoded form: `\n` characters become actual newlines inside the rendered `SEQUENCE_BULLETS = """..."""` triple-quoted block)

   The name and bypass marker come from the engine (`engine/model.js`), which uses `RESEARCH_BYPASS:` for every tool without a marker of its own.

4. Verify the substituted file is valid Python. Use the rendered absolute path (not `~`, which `open()` does not expand):
   - macOS/Linux: `python3 -c "import ast, os; ast.parse(open(os.path.expanduser('~/.claude/hooks/mygraph-first.py')).read())"`
   - Windows: `py -c "import ast, os; ast.parse(open(os.path.expanduser('~/.claude/hooks/mygraph-first.py')).read())"`
   - If the file parses successfully, the command exits silently. A `SyntaxError` means a placeholder substitution failed; re-check step 3.

5. Add this entry to `~/.claude/settings.json` under `hooks.PreToolUse[]`. **If the array already has entries, APPEND yours; do NOT replace the array** (you'll wipe out memory + other hooks).

   The new entry you're appending is just the inner object:

   ```json
   {
     "matcher": "Grep|Glob|Bash",
     "hooks": [
       { "type": "command", "command": "py \"C:/Users/<name>/.claude/hooks/mygraph-first.py\"" }
     ]
   }
   ```

   The full file should look like this AFTER your edit (illustrative; your file probably has more entries):

   ```json
   {
     "hooks": {
       "PreToolUse": [
         { "matcher": "...", "hooks": [{ "type": "command", "command": "your existing entries stay here, unchanged" }] },
         {
           "matcher": "Grep|Glob|Bash",
           "hooks": [
             { "type": "command", "command": "py \"C:/Users/<name>/.claude/hooks/mygraph-first.py\"" }
           ]
         }
       ]
     }
   }
   ```

   (No JSON comments: JSON doesn't support them. If you need a marker in your file, use a dummy key like `"_note": "..."`.)

   - Replace `py` with `python3` on macOS/Linux.
   - Replace `<name>` with your username (Windows) or expand to your full home path (POSIX), since Claude Code does NOT auto-expand `~` in hook command strings.
   - Trailing commas in JSON are invalid, so re-check after editing.

6. Reload Claude Code (`/exit` + reopen). Test by running a `Grep` in a directory with `.mygraph/`: the hook should block.

**For a custom tool**, use the `custom` profile with your tool's name, kebab name and homepage in place of its `{{TOOLS_CODE_RESEARCH_*}}` placeholders, then replace the stub bullets in the rendered hook with the tool's own commands. The substitution list is identical.

**⚠️ Advisory enforcement, not a security boundary**: the hook fails open on malformed input and unknown profile fields. Treat it as a Claude-discipline nudge, not as a sandbox.

**Why globally not project-local:** project-local hooks can trigger tool-specific template-inheritance bugs that corrupt `settings.local.json` on every Stop event. The global install sidesteps that. Re-binding a project with a different `tools.code_research` value replaces the registered hook + deletes the orphan file after confirmation.

---

## 4. Install the push guard (recommended)

The project's deny rules match command text, so a force push written as a bundle of short flags (`git push -qf`) gets past them. `hooks/push-guard.py` reads the command's text with quoting removed and blocks a `git push` carrying `--force`, `-f` inside any flag bundle, `--mirror` or a `+` refspec, wherever it appears in the command. `--force-with-lease` and `--force-if-includes` stay allowed. It only ever blocks or stays silent, never asks. Text that only mentions a force push (a commit message, a script) is blocked too, as, rarely, is a plain push chained after a quoted string that spans lines or in a Bash command with a `\` ending a line when a force word follows it anywhere, and the message says to pass such text in a file, or to put such a command on one line or run the push as its own command. It is a safety net for force pushes written the ordinary way, not a sandbox; its docstring lists what stays out of reach.

`/bindwright:setup` installs it to `~/.claude/hooks/push-guard.py`, registers it in `~/.claude/settings.json` with a Python 3.8+ interpreter found on the machine, by the name PATH finds it under or else its absolute path (`engine/home.py install-hook`, whose launcher keeps a missing file from blocking every command; a removed interpreter blocks every shell command, setup's included, until that Python is back or every hook entry with `"onFailure": "block"` whose `args` name a file in `~/.claude/hooks/` (the guards; the other hooks do not block when their Python is gone) is deleted from `~/.claude/settings.json` in a text editor), and then asks whether pushes should run without a prompt in every project. Without Python, or if you say no, pushes other than a bare `git push` ask for approval.

It installs `hooks/tool-rules.py` beside it, also on a computer that already has the push guard. After a commit or PR command, that guard reads the commit subject or PR title that landed and tells the session when it runs over 72 characters, or over 64 for a title where PRs squash-merge. Before a command, it refuses the shell patterns a session was told to stop using (an inline script with two backslashes in a row that Bash would pass on as one, `gh run watch`, the size check chained with a commit, a push and a PR in one command, `git checkout <rev> -- <path>`, `gh pr merge --admin`, a repo secret write with `gh secret set` or `delete`, and in Git Bash a dot-led git object path), each with one line on what to use instead. A message that only mentions a pattern passes, and a command it cannot read for sure passes too. A rule new to the guard starts in observe mode, unless the command it stops cannot be undone (the secret write refuses from the start): it lets the command run and appends what it would have refused to `~/.bindwright/tool-rules/observed.jsonl` (each run of 24 or more letters, digits and `_-+/=` that holds a digit, which covers most keys and tokens, is replaced by `<token>`), which `/bindwright:doctor` reports, and a later release makes it refuse once that log shows no false refusals. The rows in observe mode so far note a re-run of only some jobs (`gh run rerun --failed` or `--job`), an interactive git command (`-i`, `-p`), an inline body for `gh pr` or `gh issue` (`--body`, `-b`), a redirect into `/tmp` or `C:/tmp` (`> /tmp/x`), `jq` in Git Bash, which has none, a branch switch chained with other commands, a `gh pr merge` flag for another merge style than the one setup saved, and a `git commit` while `CHANGELOG.md` differs from the last commit's copy inside a released, dated section. That last row reads the repo too, not only the command: it reads the last commit's copy and the staged one with `git cat-file`, within 4 seconds, using the `git` on PATH and never one the repo ships, compares each dated section's text, and reads any failure as no edit. It never opens the file on disk, which the repo controls, so an edit staged in the same command as the commit (`git add ... && git commit`, `git commit -a`) is not seen. Either copy past 4 MB is not read. Each rule's mode is written in the guard itself, so nothing a session writes can relax one. It is registered the same way, so a removed interpreter blocks through it too, with the same way out.

## 4a. Install session titles (recommended)

`hooks/session-title.py` names every session on the computer after its project, then `<Project> - <purpose>` once the session's focus is clear, so several open sessions and the desktop app's session list tell projects and tasks apart. A Remote Control session on the phone or the web keeps the name Claude Code gives it there, since Claude Code does not pass a hook's title to that name; `/rename` sets both. The project name is the one setup saved in `.bindwright/project.json`, else the name of the repo's folder, else the session's folder, so it works in every project, set up or not. At the start of each session it names the purpose file, `~/.bindwright/session-titles/<session id>.purpose`, and asks the assistant to write the session's focus there in 10 words or fewer; `/start-session` writes it once the plan is approved. Its files live in that folder only, never in a project. The folder sits outside `~/.claude` because the CLI asks before every write inside a `.claude` folder, whatever the allow rules say; setup adds the rule `Edit(~/.bindwright/session-titles/**)` so the purpose is written without a prompt. A title is set once per change, so a name picked with `/rename` stays until the purpose changes.

`/bindwright:setup` installs it to `~/.claude/hooks/session-title.py` and registers it for `SessionStart` and `UserPromptSubmit` (`engine/home.py install-hook --events`).

`hooks/reply-style.py` restates the active output style's text where the model reads last: with every prompt, and after every 25 tool calls since the last prompt, since the CLI puts the style at the top of a session, where a long session buries it. It reads `outputStyle` from the project's `.claude/settings.local.json`, then `.claude/settings.json`, then `~/.claude/settings.json` (a style set by managed policy settings or a `--settings` file is not seen), and the style file named that way in the project's or `~/.claude`'s `output-styles/`; a built-in style has no file, so it adds nothing, and a subagent's tool calls are not counted. Under Straight Talk, the style Bindwright ships, it also measures each finished reply (`Stop`), up to its first code fence and skipping every paragraph with a backtick or an indented line, against the rules a pattern can see: bold labels at the start of a line, em dashes and the banned filler phrases. The next prompt's restatement names what the reply broke, with a count, and a clean reply adds nothing. Tone and rhythm stay with the restated text. Each session keeps a record of those checks, counts only and never a reply's words: while the share of its replies that broke no rule is at or above the goal (90%, or `goal` in `~/.bindwright/reply-style/config.json`), the restatement is a one-line pointer to the style in the system prompt instead of its whole text, and a new session goes by the last session's record until it has five replies of its own, unless one of its own replies has slipped already. `reply-style.py --report` prints the newest records against the goal, which `/close-session` reports, and whether the last three fell short, so the session proposes a change to the style for the rule broken most. The count, the slips and the newest 20 records live in `~/.bindwright/reply-style/`. `/bindwright:setup` installs it with the reply style and registers it for `UserPromptSubmit`, `PostToolUse` and `Stop`.

## 4b. Install the attribution guard (hook location "home")

`hooks/no-ai-attribution.py` denies a git or gh write whose text, or a message file it names, carries AI attribution: an AI co-author trailer, a "generated with" line, a session link or the robot emoji. Plain mentions of a tool pass. `/bindwright:setup` installs it next to the push guard and turns off the harness's own trailers in `~/.claude/settings.json`.

By default a bind ships both guards inside the project instead (`.claude/hooks/`, registered in the committed `.claude/settings.json`), so teammates and cloud sessions get them too; setup then installs neither here. A project launcher steps aside for a guard registered here, so a guard never runs twice.

## 4c. Mods (optional, Claude Code 2.1.287+)

`mods/` holds eleven function-hook plugins that run inside Claude Code: session facts on every prompt, a session row (model, project, branch), a compaction hand-off, a local CI watcher, a list of the loaded mods, a shared-machine work queue, skill step checks, task-list upkeep, a plan-usage pause, a local CI runner row and a cleanup of old session temp folders. Each is optional; every mod but `runners` and `shared-pc` is recommended for everyone, and `session-facts` puts the date and time on every prompt. They install globally through `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` and keep their data under `~/.claude/mods-data/<mod>/`. Four of them draw rows above the prompt that take the place of a status line, in the terminal and in the Desktop app (see `mods/README.md`).

See [`mods/README.md`](mods/README.md) for what each mod does, its default and options, how to install, test and validate it, and notes for writing your own.

## 4d. Install the browser leftovers check (recommended)

`hooks/browser-leftovers.py` looks in Claude Code's temp folder (`claude`, or `claude-<user id>` where the system temp folder is shared between users, and only when it is a real folder this user owns with no write access for its group or others, never a link), which holds every session's scratchpad, for the browser profile folders earlier sessions' scripts left behind: a folder holding a Chromium-family browser's `Local State` or `Default/Preferences`. A script that drives a headless browser often gives it a profile folder of its own (`--user-data-dir`), and one that dies or skips its cleanup leaves the folder, up to a gigabyte a run. The CLI frees a scratchpad only together with its session's transcript, weeks later, so nothing else catches it in time.

It runs when a new session starts (not on a resume or a compaction), at most once a day, and deletes nothing. A folder counts as left behind by age, the way the system temp cleaners (systemd-tmpfiles, macOS's daily cleanup) pick files: nothing anywhere inside it changed for three days, and no browser holds the lock a full Chromium-family browser keeps in its profile (a `lockfile` held open on Windows, a `SingletonLock` link naming the browser's host and process elsewhere; one that names another computer, or cannot be read, counts as held). A profile that cannot be read in full within the time limit is left out. Like those cleaners, it cannot see a program that keeps no lock, such as a headless shell, and has written nothing in three days. Every folder on the way down must be this user's with no write access for its group or others, and the starting session's own folder is never counted. The hook tells the assistant how many folders it found, how much space they hold and which projects' sessions made them, and the assistant offers the cleanup. On a yes, `browser-leftovers.py --clean <session id>` picks the same folders again, renames them all aside, reads each again and puts back any that changed in between, then deletes the rest. It never stops a browser, and on Windows the rename fails, so the folder stays, while a program holds a file inside it open. The time of the last finished look is kept in `~/.bindwright/browser-leftovers/last-check`.

`/bindwright:setup` installs it to `~/.claude/hooks/browser-leftovers.py` and registers it for `SessionStart`.

## 4e. Install the update notice (on by default)

`hooks/update-notice.py` compares each plugin installed from the wrights marketplace (`<name>@wrights` in Claude Code's `plugins/installed_plugins.json`, the install for the session's folder first, then the user-wide one) with the version the marketplace file on GitHub pins. When one is behind, it shows the user one line naming both versions and how to update, and passes the same line to the assistant. The marketplace pin moves only after a release's files are built, so a tagged release is never announced before it can be installed.

A session start only reads `~/.claude/bindwright/update-notice.json`. The first start of a day claims it by creating a marker file beside the cache, which only one session can do, and starts a background copy of itself that asks the network and saves the pins, so a session start never waits on the network and a new version shows from the next start; offline, the last pins stay. Each version is announced at most once a day. Any error prints nothing.

`/bindwright:setup` installs it to `~/.claude/hooks/update-notice.py` and registers it for `SessionStart` whenever a wrights plugin is installed, unless the user turned it off with `/bindwright:setup global`.

## 4f. Install the private words guard (optional)

`hooks/private-words.py` refuses a write that would publish a word from the user's own list, such as the name of a private project, in a public GitHub repo. The list is `~/.bindwright/private-words.txt`, one word or phrase per line with `#` comments, saved as UTF-8, and it stays on the computer: no repo holds it and nothing sends it. Without a list, or with an empty one, the guard does nothing. A list that is there but cannot be read, such as one Windows PowerShell's `>` saved as UTF-16, refuses every write the guard would check and says why.

It reads the text of `git commit`, `git merge`, `git tag` and `git notes`, of the `gh pr`, `gh issue` and `gh release` commands that write, and of the calls that write to a repo through `gh api`, with the body files they name; of the writing tools of a GitHub MCP server; and of what Claude in Chrome types or runs on a github.com repo page, which it knows from the tab list the extension puts at the end of its answers, never from the text of a page. Only when a listed word is there, or a file it would publish cannot be read before the command runs, does it ask GitHub, without signing in, whether a visitor can see the repo, and it keeps that answer for an hour. A repo a visitor cannot see takes the write. When GitHub gives no answer and none from the last hour is saved, the write is refused with the reason.

Shell commands are read by the parser in Bindwright's helper, which needs Node 18 or later. A write whose text or file is only known when it runs, such as a body held in a variable or a file the same command writes, is checked against the whole command and every file it names in plain text. So a listed word anywhere in that command refuses it, and the reason says how to write it plainly. A file the guard cannot read before the command runs, such as `--body-file "$DIR/notes.md"` or one an earlier part of the command still has to make, is refused unless the repo is one a visitor cannot see, also when the same command writes it: make the file first in a command of its own, and write its whole path as plain text. The same goes for a file an option names that is not UTF-8 text or holds more than a million bytes. Any other file that a write in doubt names is searched as UTF-8, UTF-16 with its byte order mark, or Windows-1252, its first million bytes alone, and a binary one, such as a picture, is skipped. A `cd` is sure to hold only when it opens a command and no `&` in that command may start a background job. After any other `cd`, every folder reached so far counts, one that is not there yet is unknown, and so is any past the first 16. When the repo is in doubt, as after any other `cd`, or in a clone with several GitHub remotes and no default saved for `gh`, one public repo among those it could reach is enough.

A repo, folder or API address given by a variable counts as unknown, which refuses too, a private one included. So does the repo or folder of a command with a word that may hide an option naming another one. In a `gh pr`, `gh issue` or `gh release` change, that is each word outside the options' values that is more than plain text, a variable (`$N`, `${N}`) or what a command prints that has no variables, parentheses or braces of its own (`$(git branch --show-current)`), so `${N:-5}`, `$((N+1))`, `$'...'` and PowerShell's `(...)` there leave the repo unknown. So do an action or an option's name in a variable (`gh pr "$ACTION"`, `-$METHOD`) and braces Bash expands (`{--draft,--fill}`), wherever they stand. Before a `git` subcommand, and among the words of a runner such as `env`, such braces and a variable that may turn into several words, such as one without quotes in Bash, leave the folder unknown, and so do an option's name in a variable before the subcommand and a runner's word that opens with a variable or `$'...'`. A `gh` write behind such a runner still goes by its `--repo` when that is written out. A `gh issue develop` has an option of its own for the repo that gets the branch, so it also needs its issue in plain text, each variable in quotes right after its option, and only the options `gh issue develop --help` lists. The reason says how to write all of these: in plain text, with anything the shell works out, such as a number, set as a variable first and given in quotes.

An issue or pull request number given so in any other `gh` write is judged by the repo `--repo` names, or else the folder's, and by every repo the rest of the command names, since the variable may hold any of them: each github.com or API address outside the write's own literal text, and each `--repo` of another `gh` command. A `--repo` held by a variable or a loop counts as unknown. A `GH_REPO` in the command or in the session's own environment counts beside the folder's repo, since the line does not show whether `gh` gets it, unless a runner such as `env` gives it to that very command. The guard asks GitHub about a repo whose own name holds a listed word only when the write goes there by its folder, by `--repo` or by an address of its own. Any other such repo, one of several folders the write may run in included, counts as unknown and is never asked about. In a remote's address, an SSH alias without a dot, or with `github.com` in it, is read as GitHub's. A write from a folder the guard cannot know is refused, with the reason. A command the parser cannot read, such as one with a bash array, is refused in any repo, a private one included, when its words name `git` beside `commit`, `merge`, `tag` or `notes`, `gh` beside a `pr`, `issue` or `release` change, or `gh api` beside an option that sends something, even when they only stand in a search, a message or the options of another program. GitHub is not asked about it, and any other command the parser cannot read runs.

A change sent through GitHub's GraphQL API names its target by an id, so it is judged by the repo `gh` would pick in that folder. A query the guard cannot see counts as a change.

It is a safety net for honest slips, in commands written the ordinary way, not for attempts to hide a name. A variable is taken to hold what the rest of the command spells in plain text, so an option, an address, a file or a listed word that it gets in escapes, in pieces or from another program goes unseen. It does not read a command whose program is not written out as `git` or `gh`, as when a variable holds it (`"$GH" pr create`), or one started by a program other than the usual runners (`sudo`, `doas`, `env`, `command`, `exec`, `time`, `timeout`, `nohup`, `nice`, `ionice`, `stdbuf`, `setsid`, `xargs` and `winpty`). Nor does it read the files a commit or a release adds, the names a file pattern such as `*.md` turns into, a branch name `git push` sends, text another program builds or prints while the command runs (`cat` in a pipe included), a file given on standard input, a web request sent with `curl`, `wget` or PowerShell's web commands, a variable set by an earlier command, a commit made before its folder has a GitHub remote, a command given to another shell as text (`bash -c "..."`), other `gh` commands such as `gh repo edit`, gists or wikis, and it does not look at what was published before. A word is found as your list spells it, in a JSON file also behind the escapes JSON allows, and anywhere behind HTML entities. It may be missed in another spelling, such as one with a curly apostrophe, percent-encoded in a link, or behind escapes in program code or in JSON written into the command itself.

`private_words_sweep.py <owner>/<repo>`, in the helper's `engine/` folder, does look back: it lists each issue, pull request, comment, review and release of that repo that holds a listed word, and each old version of an edited text that does, with links. It reads with the user's own `gh` login, compares on the computer so the words are never sent, names whatever it could not read, and changes nothing. Commits, tags, files, old titles, discussions, gists and wikis are not read. An old version can only be deleted by hand on GitHub's page.

`/bindwright:setup` installs it to `~/.claude/hooks/private-words.py`, with its modules in the `private_words/` folder beside it, and registers it for `PreToolUse` and `PostToolUse` on the shell and MCP tools.

---

## 5. Verify

After merging, start a fresh Claude Code session in any project and ask:

> "What's the rule for code research in this project?"

Claude should answer from the global `~/.claude/CLAUDE.md`, not by reading files. If it answers correctly, the global setup is good.
