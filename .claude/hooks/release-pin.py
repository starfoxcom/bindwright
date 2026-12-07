r"""PreToolUse hook, this repo's own: refuse a Bindwright release until the wrights marketplace pins it.

A release whose tag goes out before the marketplace pin leaves the release without files: its build
refuses to attach a zip the marketplace does not pin, and installs keep the old version meanwhile.
So before `git tag <version>` or `gh release create <version>` runs for the version in `VERSION`,
this hook reads `.claude-plugin/marketplace.json` on the main branch of `starfoxcom/wrights` with
`gh api` and refuses unless its `bindwright` entry names that version and its release zip.

A tag or release of another version (a FindWright release cut from this session, a backup tag) is
not this repo's release and runs. Commands are read by the release reader in `version-check.py`
beside this file, so quoted text and wrapped commands read as they do there. A tag or release whose
version is built at run time counts as this release, so it runs only once the pin names `VERSION`.
It fails closed: when the command cannot be read, the check runs out of time or the marketplace
cannot be read, the release is blocked with why.
Not a template: `_core/` has no copy, and no other project gets it.
"""

import importlib.util
import json
import os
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


def is_unread_release(words):
    """Whether the words may create a tag or release whose version the reader cannot know: one built
    at run time (`git tag "v$(cat VERSION)"`), or one behind an option word built at run time."""
    rest = READER.git_subcommand(words)
    if rest and rest[0] == "tag":
        found, options = READER.read_options(rest[1:], READER.TAG_VALUE)
        named = {READER.long_name(option, READER.TAG_NOT_CREATING) for option in options}
        is_creating = bool(found) and not READER.TAG_NOT_CREATING & named
        return is_creating and (found[0] is None or READER.UNKNOWN_OPTION in options)
    parts = READER.gh_action(words)
    if not parts or parts[0] != "release" or parts[1] not in READER.GH_CREATE:
        return False
    found, options = READER.read_options(parts[2], READER.RELEASE_VALUE)
    return not found or found[0] is None or READER.UNKNOWN_OPTION in options


def released_versions(commands, project):
    """Every version the commands tag or release, bare of a leading v; None for one the reader cannot know."""
    found = []
    for words in (run for words in commands for run in READER.runs_in(words)):
        if is_unread_release(words):
            found.append(None)
            continue
        parts = READER.gh_action(words)
        is_pr = parts is not None and parts[0] == "pr"
        release = READER.release_from_git(words) or (None if is_pr else READER.release_from_gh(words, project))
        if release:
            found.append(release[0].lstrip("v"))
    return found


def refusal(command, shell, project):
    """Why the command is blocked, or None."""
    if not READER.may_be_release(command):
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
        return ("Blocked: this command may tag or publish a Bindwright release, and the release pin check "
                "could not read it. Run the release as a plain git tag or gh release create command.")
    versions = released_versions(commands, project)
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
