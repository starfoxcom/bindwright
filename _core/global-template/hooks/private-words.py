#!/usr/bin/env python3
"""PreToolUse guard: refuse a write that would publish a private word to a public GitHub repo.

The words are listed in ~/.bindwright/private-words.txt, one per line (UTF-8, a BOM and CRLF
accepted; blank lines and # comments ignored). Matching ignores case, and a word matches only
where no letter or digit touches its ends, except that a word may follow an escape that ends in one,
such as \\n: a listed ask is found in src\\task too. A missing or empty list lets every call run. One
that is there but cannot be read, as when it is not UTF-8, refuses every call the guard would check.

A shell command is read by the helper's parser, one simple command at a time, in order. A write
to GitHub is a git commit or merge, a git tag that creates, a git notes add, append or edit, a gh
pr, issue or release change, or a gh api call that changes. Each write is checked in one of two ways:

- Plain: its text is every word it holds, except a commit's paths, and every file it publishes. Its
  repo is the one it names, else the one git or gh picks in its folder.
- In doubt: a word is built at run time, a body comes from another program, or the line names a file
  of the write twice. The whole command, as written and as its programs get its words, and every file
  it names in plain text are then checked too, for every repo the write could go to. A repo, address,
  folder or method given at run time counts as unknown, never as the harmless one, and so does the
  repo or folder of a command with a word that may hide an option, in a private repo too:
  - A gh pr, issue or release change shows its action and the name of each option as plain text, has
    no braces bash expands, and outside its options' values holds only plain text, variables ($N,
    ${N}) and what a command prints that has no variables, parentheses or braces of its own. Anything
    else there, such as ${N:-5}, $((N+1)), $'...' or PowerShell's (...), leaves its repo unknown.
  - In PowerShell, a backslash that may end a word leaves the repo of a gh pr, issue or release change
    unknown, wherever in the whole command it stands: one of an odd number in a row, before anything
    but a letter, a digit or one of _ . * -. Windows PowerShell 5.1 can join the next words to such a
    word, a repo option among them.
  - Before a git subcommand and among the words of a runner such as env, a word with such braces or
    one that may be several, as a variable without quotes in bash, leaves the folder unknown. So do
    an option built at run time before the subcommand and a runner's word that opens with a built
    part. A runner's word leaves GH_REPO unknown too, but a gh write that names its repo keeps it.
  - A gh issue develop may name its branch's repo in an option, so its issue is plain text too, each
    variable is one word and the value of an option, and only options its help lists count.
  A cd is sure to hold only when it opens the command and no & in it may start a background job;
  after any other, every folder reached counts, one that is not there yet is unknown, and so is any
  past the first 16. A number in a variable, as in gh issue comment "$N", is judged by the repo --repo
  names, else by the folder's, and by every repo the rest of the line names, since the variable may
  hold it: each github.com or API address outside the write's own literal words, and each --repo or
  API address of another gh command. A --repo that is no command's option counts as unknown, and so
  does a repo the write only may go to whose own name holds a listed word, which is never asked about.

A file a write publishes that cannot be read before the command runs, as with a variable in its path,
one not there yet, one that is not UTF-8 text or one of more than a million bytes, refuses the write
unless its repo is one a visitor cannot see. Only files an option names count. Any other file a write
in doubt names is searched as UTF-8, UTF-16 with its byte order mark, or Windows-1252, its first
million bytes alone, and one that is binary is skipped.

A listed word is found as the list spells it, in a JSON file also behind the escapes JSON allows, and
anywhere behind HTML entities, each read once, as GitHub does. It may be missed in any other spelling,
such as an escape in program code or in JSON that another JSON string or the command itself holds.

A command the parser cannot read is refused in any repo, with no lookup, when its words name git
beside commit, merge, tag or notes, gh beside a pr, issue or release change, or gh api beside an
option that sends something, wherever in it they stand. Any other one runs.

It catches honest slips, in commands written the way people and Claude write them, not attempts to
hide a word. A variable is taken to hold what the rest of the command spells in plain text, so an
option, an address, a file or a listed word it gets in escapes, in pieces or from another program
goes unseen.

Not read: a command whose program is not written out as git or gh, as when a variable holds it ("$GH"
pr create), one that a program other than the RUNNERS in words.py starts, files a commit or release
adds, a branch name git push sends, text another program builds or prints, cat included, and text or
files given on standard input beyond what the command itself holds, the names a file pattern turns
into, a web request (curl, wget, PowerShell's web commands), a variable an earlier call set, a commit
made before its folder has a GitHub remote, a command given as text to another shell (bash -c "..."),
gists, wikis, and gh commands other than pr, issue, release and api. A GraphQL change names its
target by an id, so it is judged by the repo gh would pick. MCP tools are checked by their text,
browser text by the address of its tab, which only the extension's own tab list gives, never the text
of a page.

A repo is public when api.github.com says so for its address, asked without a login or the GitHub
CLI: a 200 with private false is public, and a 404 is hidden (a visitor cannot see it, so the write
passes). Public and hidden answers are kept for an hour. When GitHub gives none, an older public one
still refuses the write, and an older hidden one no longer lets it pass. Requests use the system proxy
settings, as any HTTPS client does.

Its reading lives in the private_words/ folder beside it, which ships with it: words.py reads a shell
command, writes.py finds the writes in it, repos.py places and looks up a repo, and plans.py judges
each tool call.

A refusal is JSON on stdout (permissionDecision deny), exit 0; anything else is a silent exit 0.
"""

import html
import importlib.util
import json
import os
import re
import sys

LIST_PARTS = (".bindwright", "private-words.txt")
# A shell command is read when it names git or gh and holds one of the second.
GITHUB_NAMES = re.compile(r"(?<!\w)(?<!\w-)(?:git|gh)(?![\w-])", re.IGNORECASE)
WRITE_WORDS = ("commit", "merge", "tag", "notes", "pr", "issue", "release", "api")
BROWSER = "mcp__claude-in-chrome__"
BROWSER_TEXTS = ("browser_batch", "form_input", "javascript_tool")
NO_FOLDER = ("BLOCKED (private words): the folder private_words/ beside this guard, which reads the call,"
             " is missing. Copy it back from Bindwright's helper: `cp -r ~/.bindwright/helper/node_modules/"
             "bindwright/_core/global-template/hooks/private_words ~/.claude/hooks/` (`helper/python/bindwright`"
             " after a pip install).")
BAD_LIST = ("BLOCKED (private words): ~/.bindwright/private-words.txt cannot be read, so no write can be checked"
            " against it. Save it as UTF-8 text, or delete it to turn this guard off.")

LETTER = r"[^\W_]"
# Where a word may start: after anything but a letter or digit, or after an escape that ends in one.
WORD_START = "(?:(?<!" + LETTER + r")|(?<=[\\\x60][0abefnrtv]))"
SPACE = r"(?:\s|[\\\x60][fnrtv])+"
# A JSON string, which never spans lines. One left open is taken to the end of its line, so that no
# text is read twice.
JSON_STRING = re.compile(r'"(?:[^"\\\n]+|\\.)*"?')
ENTITY = re.compile(r"&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});")


def without_json_escapes(text):
    """A text with each JSON string in it as a program reads it."""
    def as_read(match):
        try:
            return f'"{json.loads(match.group(), strict=False)}"' if "\\" in match.group() else match.group()
        except ValueError:
            return match.group()
    return JSON_STRING.sub(as_read, text) if "\\" in text else text


def without_entities(text):
    """A text with each HTML entity as the character a page shows for it."""
    return ENTITY.sub(lambda match: html.unescape(match.group()), text)


class Words:
    """The listed words, searched for in a text as it is written, as JSON, and as a page shows both."""

    def __init__(self, entries):
        self.entries = entries
        alternatives = "|".join(SPACE.join(map(re.escape, entry.split())) for entry in entries)
        self.pattern = re.compile(f"{WORD_START}(?:{alternatives})(?!{LETTER})", re.IGNORECASE)

    def search(self, text):
        """The match of the first listed word a text holds, or None."""
        written = (text, without_json_escapes(text))
        forms = dict.fromkeys((*written, *map(without_entities, written)))
        return next(filter(None, map(self.pattern.search, forms)), None)


def load_words():
    """The listed words, or None when the list is missing or empty. A list that
    is there but cannot be read raises an OSError or a ValueError."""
    try:
        with open(os.path.join(os.path.expanduser("~"), *LIST_PARTS), "rb") as handle:
            text = handle.read().decode("utf-8-sig")
    except FileNotFoundError:
        return None
    if "\0" in text:
        raise ValueError("the list is not UTF-8")
    lines = (line.strip() for line in text.splitlines())
    entries = [line for line in lines if line and not line.startswith("#")]
    return Words(entries) if entries else None


def load_judge():
    """The package's judge, or None when the folder is missing. It is loaded by its own path, never
    through sys.path, so no other file beside the hook can stand in for one of its modules."""
    folder = os.path.join(os.path.dirname(os.path.abspath(__file__)), "private_words")
    spec = importlib.util.spec_from_file_location(
        "private_words", os.path.join(folder, "__init__.py"), submodule_search_locations=[folder])
    sys.dont_write_bytecode = True
    try:
        package = sys.modules["private_words"] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(package)
        from private_words.plans import judge
    except (ImportError, OSError):
        return None
    return judge


def needs_reading(event):
    """Whether a call may publish text to GitHub: a shell command that names it with a word a write
    uses, a browser call that puts text into a page, or an MCP call that names a repo and its owner."""
    name, tool_input = event.get("tool_name"), event.get("tool_input")
    if not isinstance(name, str) or not isinstance(tool_input, dict):
        return False
    if name in ("Bash", "PowerShell"):
        command = tool_input.get("command")
        return isinstance(command, str) and bool(GITHUB_NAMES.search(command)) and any(
            word in command.lower() for word in WRITE_WORDS)
    if name.startswith(BROWSER):
        short = name[len(BROWSER):]
        return short in BROWSER_TEXTS or short == "computer" and tool_input.get("action") == "type"
    return name.startswith("mcp__") and all(
        isinstance(tool_input.get(key), str) for key in ("owner", "repo"))


def refusal(event, words):
    """Why a call the guard has to read is refused, or None. A finished call only has its tab listing
    remembered. words is None when the list cannot be read."""
    is_finished = event.get("hook_event_name") == "PostToolUse"
    if words is None:
        return None if is_finished else BAD_LIST
    judge = load_judge()
    if judge is None:
        return None if is_finished else NO_FOLDER
    return judge(event, words)


def main():
    try:
        event = json.loads(sys.stdin.buffer.read())
    except ValueError:
        return
    is_finished = isinstance(event, dict) and event.get("hook_event_name") == "PostToolUse"
    if not isinstance(event, dict) or not is_finished and not needs_reading(event):
        return
    try:
        words = load_words()
        if words is None:
            return
    except (OSError, ValueError):
        words = None
    reason = refusal(event, words)
    if reason:
        sys.stdout.write(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    main()
