r"""PreToolUse hook, this repo's own: refuse a Bindwright release until the wrights marketplace pins it.

A release whose tag goes out before the marketplace pin leaves the release without files: its build
refuses to attach a zip the marketplace does not pin, and installs keep the old version meanwhile.
So before `git tag <version>` or `gh release create <version>` runs for the version in `VERSION`,
this hook reads `.claude-plugin/marketplace.json` on the main branch of `starfoxcom/wrights` with
`gh api` and refuses unless its `bindwright` entry names that version and its release zip.

A tag or release of another version (a FindWright release cut from this session, a backup tag) is
not this repo's release and runs. Commands are read by the release reader in `version-check.py`
beside this file, so quoted text and wrapped commands read as they do there. What is read: `git` and
`gh` as command words, first in a command or behind a wrapper that runs them as written (`env`
with settings only, `timeout <duration>`, a bare `sudo`, `nohup`, `nice` or `time`). Among those, a
command skips the pin only when it provably makes no Bindwright release (a literal tag or release
of another version, a tag listing or deletion, any other literal subcommand). Any other tag or
release, its version or its words built at run time included, counts as this release and runs only
once the pin names `VERSION`; so does a `git` with a global option the reader does not know, and a
`git` or `gh` behind any other wrapper, which may supply or swap its words (`xargs -I{} git {} v1`,
`command -v gh` included). This hook is an early warning, not the gate. Text another
program runs is not read: a string handed to a shell (`bash -c`, `eval`, a here-document), a
script, an alias, `gh api` or a push of a tag ref. The release build backs those up, since it
refuses a zip the marketplace does not pin.
It fails closed: when a command whose text names a tag or release cannot be read, the check runs out
of time or the marketplace cannot be read, the release is blocked with why.
Not a template: `_core/` has no copy, and no other project gets it.
"""

import importlib.util
import json
import os
import re
import subprocess
import sys

MARKETPLACE_REPO = "starfoxcom/wrights"
MARKETPLACE_PATH = ".claude-plugin/marketplace.json"
PLUGIN = "bindwright"
HERE = os.path.dirname(os.path.abspath(__file__))


def release_reader():
    """version-check.py beside this file, loaded as a module, for its command reader."""
    spec = importlib.util.spec_from_file_location("version_check_hook", os.path.join(HERE, "version-check.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


READER = release_reader()


class PinUnreadable(Exception):
    """The marketplace file could not be read or holds no Bindwright entry."""


def marketplace_pin():
    """(version, zip url) the marketplace on wrights' main branch pins for Bindwright."""
    gh = READER.trusted_program("gh")
    if not gh:
        raise PinUnreadable("gh is not on PATH")
    argv = [gh, "api", f"repos/{MARKETPLACE_REPO}/contents/{MARKETPLACE_PATH}?ref=main",
            "-H", "Accept: application/vnd.github.raw"]
    try:
        out = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace",
                             timeout=READER.seconds_left())
        plugins = json.loads(out.stdout).get("plugins") if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError, ValueError, AttributeError) as error:
        raise PinUnreadable(str(error)) from None
    if out.returncode != 0:
        raise PinUnreadable((out.stderr or out.stdout).strip() or f"gh exited {out.returncode}")
    entry = next((plugin for plugin in plugins or [] if isinstance(plugin, dict) and plugin.get("name") == PLUGIN),
                 None)
    if not entry:
        raise PinUnreadable(f"the file names no {PLUGIN} plugin")
    source = entry.get("source") if isinstance(entry.get("source"), dict) else {}
    return str(entry.get("version")), str(source.get("url"))


def repo_version(project):
    """The version in the repo's VERSION file without its leading v, or None."""
    try:
        with open(os.path.join(project, "VERSION"), encoding="utf-8") as handle:
            return handle.read().strip().lstrip("v") or None
    except OSError:
        return None


# The first pass over a command's text, before the shell parser: git or gh named as a word, with
# `tag` or `release` anywhere or a word the shell builds at run time, which could spell either.
NAMES_GIT = re.compile(r"\b(?:git|gh)\b", re.IGNORECASE)
MAY_NAME_RELEASE = re.compile(r"tag|release|[$`]", re.IGNORECASE)
SETTING = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=.*", re.DOTALL)
DURATION = re.compile(r"\d+(?:\.\d+)?[smhd]?")
# git's global options that take no value; with the reader's value options, every one it reads.
GIT_GLOBAL_FLAGS = {"-p", "--paginate", "-P", "--no-pager", "--bare", "--no-replace-objects",
                    "--no-lazy-fetch", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs",
                    "--icase-pathspecs", "--no-optional-locks", "--no-advice"}


def may_release(command):
    """Whether the command may tag or publish a release, so the shell parser reads it."""
    return bool(NAMES_GIT.search(command) and MAY_NAME_RELEASE.search(command))


def has_unknown_git_option(words):
    """Whether a git command names a global option the reader does not know, which may take a
    value and so move the subcommand."""
    if READER.program(words) != "git":
        return False
    index = 1
    while index < len(words) and isinstance(words[index], str) and words[index].startswith("-"):
        word = words[index]
        if word.partition("=")[0] not in READER.GIT_GLOBAL_VALUE | GIT_GLOBAL_FLAGS:
            return True
        index += 2 if word in READER.GIT_GLOBAL_VALUE else 1
    return False


def git_tag_release(args):
    """What `git tag <args>` releases: its literal version, "" when it provably makes no tag (a
    named list or delete mode, or a plain listing), else None."""
    found, options = READER.read_options(args, READER.TAG_VALUE)
    # A list or delete mode named in the words makes no tag, whatever a run-time word adds to it.
    if READER.TAG_NOT_CREATING & {READER.long_name(option, READER.TAG_NOT_CREATING) for option in options}:
        return ""
    if READER.UNKNOWN_OPTION in options:
        return None
    if not found:
        return ""
    return found[0] and found[0].lstrip("v")


def release_of(words):
    """What one command releases, read as an allow-list: the literal version it tags or releases,
    bare of a leading v; "" when it provably makes no release; None for anything else that may."""
    if not words or not isinstance(words[0], str) or has_unknown_git_option(words):
        return None
    rest = READER.git_subcommand(words)
    if rest is not None:
        if not rest:
            return ""
        if rest[0] == "tag":
            return git_tag_release(rest[1:])
        return None if not isinstance(rest[0], str) else ""
    if READER.program(words) != "gh":
        return ""
    at = READER.past_gh_options(words, 1)
    group = words[at] if at < len(words) else None
    if not isinstance(group, str):
        return None
    if group != "release":
        return ""
    parts = READER.gh_action(words)
    if parts is None or not isinstance(parts[1], str):
        return None
    _, action, args = parts
    if action not in READER.GH_CREATE:
        return ""
    found, options = READER.read_options(args, READER.RELEASE_VALUE)
    if not found or found[0] is None or READER.UNKNOWN_OPTION in options:
        return None
    return found[0].lstrip("v")


def released_versions(commands):
    """Every version the commands may tag or release; None for one the reader cannot name."""
    found = []
    for words in commands:
        for at, run in enumerate(READER.runs_in(words)):
            runs_as_written = at == 0 or runs_words_as_written(words[:len(words) - len(run)])
            release = release_of(run) if runs_as_written else None
            if release != "":
                found.append(release)
    return found


def runs_words_as_written(wrapper):
    """Whether the words before a wrapped git or gh only run it, never adding to or swapping its
    words: an allow-list, so any other wrapper (`xargs`, `command`) leaves the run unread."""
    name, rest = READER.program(wrapper), wrapper[1:]
    if not all(isinstance(word, str) for word in rest):
        return False
    if name == "env":
        return all(SETTING.fullmatch(word) for word in rest)
    if name == "timeout":
        return len(rest) == 1 and bool(DURATION.fullmatch(rest[0]))
    return name in ("sudo", "nohup", "nice", "time") and not rest


def refusal(command, shell, project):
    """Why the command is blocked, or None."""
    if not may_release(command):
        return None
    try:
        return pin_refusal(command, shell, project)
    except READER.OutOfTime:
        return f"Blocked: this command may tag or publish a Bindwright release, and {READER.OUT_OF_TIME}"


def pin_refusal(command, shell, project):
    """Why the command, which may make a release, is blocked, or None; raises OutOfTime."""
    READER.SESSION_FOLDER = project
    project = READER.git_output(project, "rev-parse", "--show-toplevel") or project
    version = repo_version(project)
    if not version:
        return None
    commands = READER.shell_commands(command, shell)
    if commands is None:
        # Read wider than the version check, so an unreadable command blocks only when its text
        # names a release the way that check's own first pass does.
        if not READER.may_be_release(command):
            return None
        return ("Blocked: this command may tag or publish a Bindwright release, and the release pin check "
                "could not read it. Run the release as a plain git tag or gh release create command.")
    versions = released_versions(commands)
    if version not in versions and None not in versions:
        return None
    try:
        pinned, url = marketplace_pin()
    except PinUnreadable as error:
        return (f"Blocked release v{version}: the wrights marketplace could not be read ({error}). "
                "Check `gh auth status`, then run the command again.")
    if pinned == version and f"/download/v{version}/" in url:
        return None
    return (f"Blocked release v{version}: the wrights marketplace on main pins Bindwright {pinned}. "
            "Pin it first: `python tools/pack_plugin.py --marketplace` on the release commit prints the "
            "entry, then merge it in a wrights PR (CONTRIBUTING.md, Releasing step 6) and run this again.")


def main():
    if os.environ.get("GITHUB_ACTIONS") == "true":
        return 0
    try:
        data = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except ValueError:
        return 0
    if not isinstance(data, dict) or data.get("tool_name") not in ("Bash", "PowerShell"):
        return 0
    tool_input = data.get("tool_input")
    command = tool_input.get("command") if isinstance(tool_input, dict) else None
    if not isinstance(command, str):
        return 0
    places = (data.get("cwd"), os.environ.get("CLAUDE_PROJECT_DIR"))
    project = next((place for place in places if isinstance(place, str) and place), os.getcwd())
    shell = "powershell" if data.get("tool_name") == "PowerShell" else "bash"
    reason = refusal(command, shell, project)
    if not reason:
        return 0
    print(reason, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
