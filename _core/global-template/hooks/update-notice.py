"""SessionStart hook: say once a day when a Bindwright or FindWright release newer than this
computer's install is out.

The hook changes nothing but its own cache and a marker file beside it, in the Claude Code config
folder. A session start reads only the cache: the wrights plugins Claude Code has installed, the
versions the wrights marketplace pins, and the day each notice was last shown. It never touches
the network. The first start of a calendar day claims the day by creating that day's marker file,
which only one process can do, and starts a detached copy of this file with `--refresh`. That
copy asks the marketplace in the background, with a short timeout, and keeps the pins it gets.
So a pin shows from the next session start, not from the one that claimed the day, and the
marketplace is asked at most once a day. When it cannot be read, the pins from the last answer
stay in force.
"""
import contextlib
import datetime
import http.client
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request

FETCH_SECONDS = 2
MAX_ANSWER_BYTES = 1024 * 1024
DEFAULT_REPO = "starfoxcom/wrights"
MARKETPLACE = "wrights"
# Followed by the local date: the marker of the day whose marketplace check has been claimed.
CLAIM_PREFIX = "update-notice-checked-"
REPO_PATTERN = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
NAME_PATTERN = re.compile(r"[a-z][a-z0-9-]{0,40}")
VERSION_PATTERN = re.compile(r"v?([0-9]+)\.([0-9]+)\.([0-9]+)")
DISPLAY_NAMES = {"bindwright": "Bindwright", "findwright": "FindWright"}
# /bindwright:update brings every wrights plugin current, FindWright included.
UPDATE_HINT = "/plugin updates it, or /bindwright:update in a repo Bindwright set up, then /reload-plugins."


def config_dir():
    return os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")


def cache_path(config):
    return os.path.join(config, "bindwright", "update-notice.json")


def read_json(path):
    """The JSON value in `path`, or None when the file is missing or not JSON."""
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def get(value, key):
    """`value[key]` when `value` is an object that holds it, else None."""
    return value.get(key) if isinstance(value, dict) else None


def as_object(value):
    return value if isinstance(value, dict) else {}


def clean_name(value):
    """The plugin name when it is short and lowercase enough to show, else None."""
    return value if isinstance(value, str) and NAME_PATTERN.fullmatch(value) else None


def clean_version(value):
    """`x.y.z` for a version written so (a leading `v` is dropped), else None."""
    match = VERSION_PATTERN.fullmatch(value) if isinstance(value, str) else None
    return ".".join(str(int(part)) for part in match.groups()) if match else None


def version_key(version):
    """Sorts clean versions by their numbers, so 8.10.0 is newer than 8.9.9."""
    return tuple(int(part) for part in version.split("."))


def normal(path):
    return os.path.normcase(os.path.abspath(path))


def is_inside(path, folder):
    """Whether `path` is `folder` or lies below it."""
    try:
        return os.path.commonpath([normal(path), normal(folder)]) == normal(folder)
    except ValueError:
        return False


def is_entry(entry):
    """Whether an installed-plugin entry has the shape this hook reads."""
    if not isinstance(entry, dict) or not isinstance(entry.get("version"), str):
        return False
    if not isinstance(entry.get("scope"), str):
        return False
    project_path = entry.get("projectPath")
    return project_path is None or (isinstance(project_path, str) and project_path != "")


def applying_entry(entries, cwd):
    """The entry of a plugin that applies to `cwd`: the deepest project entry whose folder holds
    it, else the first user or managed entry. None when neither applies."""
    entries = [entry for entry in entries if is_entry(entry)]
    projects = [entry for entry in entries
                if entry.get("projectPath") and is_inside(cwd, entry["projectPath"])]
    if projects:
        return max(projects, key=lambda entry: len(normal(entry["projectPath"])))
    for entry in entries:
        if entry.get("scope") in ("user", "managed"):
            return entry
    return None


def managed_settings_path():
    """Where an administrator installs Claude Code's managed settings on this system."""
    if os.name == "nt":
        program_files = os.environ.get("ProgramFiles") or r"C:\Program Files"
        return os.path.join(program_files, "ClaudeCode", "managed-settings.json")
    if sys.platform == "darwin":
        return "/Library/Application Support/ClaudeCode/managed-settings.json"
    return "/etc/claude-code/managed-settings.json"


def is_enabled(plugin_id, config, cwd):
    """False when the most specific settings file that sets the plugin's `enabledPlugins` entry
    sets it to false, in Claude Code's order: managed, the project's local and shared settings,
    then the user's. A plugin turned off in /plugin stays installed, so this is what tells."""
    settings = (
        managed_settings_path(),
        os.path.join(cwd, ".claude", "settings.local.json"),
        os.path.join(cwd, ".claude", "settings.json"),
        os.path.join(config, "settings.json"),
    )
    for path in settings:
        enabled = get(read_json(path), "enabledPlugins")
        if isinstance(enabled, dict) and plugin_id in enabled:
            return enabled[plugin_id] is not False
    return True


def installed_versions(config, cwd):
    """{plugin name: installed version} for each enabled wrights plugin that applies to `cwd`."""
    plugins = get(read_json(os.path.join(config, "plugins", "installed_plugins.json")), "plugins")
    if not isinstance(plugins, dict):
        return {}
    installed = {}
    for plugin_id, entries in plugins.items():
        name, _, marketplace = plugin_id.rpartition("@")
        if marketplace != MARKETPLACE or not isinstance(entries, list):
            continue
        if not is_enabled(plugin_id, config, cwd):
            continue
        entry = applying_entry(entries, cwd)
        if entry is not None:
            installed[name] = entry["version"]
    return installed


def parse_pins(answer):
    """{name: version} from a marketplace file, keeping only the entries with a name and a
    clean version. None when the file is not shaped like a marketplace."""
    plugins = get(answer, "plugins")
    if not isinstance(plugins, list):
        return None
    pins = {}
    for plugin in plugins:
        name, version = clean_name(get(plugin, "name")), clean_version(get(plugin, "version"))
        if name and version:
            pins[name] = version
    return pins


def is_repo(value):
    return isinstance(value, str) and REPO_PATTERN.fullmatch(value) is not None


def marketplace_url(config):
    """The marketplace file to ask: BINDWRIGHT_MARKETPLACE_URL when set, else the wrights
    marketplace's GitHub repo as Claude Code records it, else the default repo."""
    override = os.environ.get("BINDWRIGHT_MARKETPLACE_URL")
    if override:
        return override
    known = read_json(os.path.join(config, "plugins", "known_marketplaces.json"))
    source = get(get(known, MARKETPLACE), "source")
    repo = get(source, "repo")
    if get(source, "source") != "github" or not is_repo(repo):
        repo = DEFAULT_REPO
    return "https://raw.githubusercontent.com/{}/main/.claude-plugin/marketplace.json".format(repo)


def fetch_pins(url):
    """The pins the marketplace file at `url` holds, or None when it cannot be read as one."""
    try:
        with urllib.request.urlopen(url, timeout=FETCH_SECONDS) as response:
            body = response.read(MAX_ANSWER_BYTES + 1)
    except (OSError, ValueError, http.client.HTTPException):
        return None
    if len(body) > MAX_ANSWER_BYTES:
        return None
    try:
        answer = json.loads(body.decode("utf-8"))
    except ValueError:
        return None
    return parse_pins(answer)


def pending_notice(name, installed_version, pins):
    """(key, line) for a plugin whose pinned version is newer than the installed one, else None.
    Only names and clean versions reach the line, so a hostile marketplace cannot put text in it."""
    pinned, installed = clean_version(pins.get(name)), clean_version(installed_version)
    if not (clean_name(name) and pinned and installed):
        return None
    if version_key(pinned) <= version_key(installed):
        return None
    display = DISPLAY_NAMES.get(name, name)
    line = "{} {} is out; this computer has {}. {}".format(display, pinned, installed, UPDATE_HINT)
    return "{}@{}".format(name, pinned), line


def notices(installed, pins, shown, today):
    """The (key, line) pairs to show now: one per installed plugin behind its pin and not yet
    shown today."""
    found = []
    for name, installed_version in sorted(installed.items()):
        notice = pending_notice(name, installed_version, pins)
        if notice and shown.get(notice[0]) != today:
            found.append(notice)
    return found


def save_cache(path, cache):
    """Writes `cache` through a temp file, so a read during the write sees the old copy. True
    when the write landed."""
    temp = None
    try:
        folder = os.path.dirname(path)
        os.makedirs(folder, exist_ok=True)
        descriptor, temp = tempfile.mkstemp(dir=folder, suffix=".tmp")
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(cache, handle)
        os.replace(temp, path)
        return True
    except OSError:
        if temp is not None:
            with contextlib.suppress(OSError):
                os.remove(temp)
        return False


def todays_shown(cache, today):
    return {key: day for key, day in as_object(cache.get("shown")).items() if day == today}


def record_shown(path, keys, today):
    """Marks `keys` as shown today. True when the mark landed."""
    cache = as_object(read_json(path))
    cache["shown"] = {**todays_shown(cache, today), **dict.fromkeys(keys, today)}
    return save_cache(path, cache)


def claim_day(folder, today):
    """True for the one process that creates today's marker file in `folder`. Exclusive creation
    makes the claim atomic, so sessions that start together ask the marketplace once between
    them, and a folder that cannot be written claims nothing. Earlier days' markers are removed."""
    try:
        os.makedirs(folder, exist_ok=True)
        os.close(os.open(os.path.join(folder, CLAIM_PREFIX + today),
                         os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    except OSError:
        return False
    for name in os.listdir(folder):
        if name.startswith(CLAIM_PREFIX) and name != CLAIM_PREFIX + today:
            with contextlib.suppress(OSError):
                os.remove(os.path.join(folder, name))
    return True


def start_refresh():
    """Starts a detached copy of this file with `--refresh`, so the marketplace is asked outside
    the session start. A copy that cannot be started is dropped: the day is already claimed."""
    options = {
        "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL,
        "cwd": tempfile.gettempdir(),
    }
    if os.name == "nt":
        options["creationflags"] = (getattr(subprocess, "DETACHED_PROCESS", 0)
                                    | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
                                    | getattr(subprocess, "CREATE_NO_WINDOW", 0))
    else:
        options["start_new_session"] = True
    try:
        subprocess.Popen([sys.executable, "-I", os.path.abspath(__file__), "--refresh"], **options)
    except (OSError, ValueError):
        pass


def refresh(config):
    """Asks the marketplace and keeps its pins in the cache. The cache's `shown` marks stay as
    they are on disk. A marketplace that cannot be read leaves the cache as it is."""
    fetched = fetch_pins(marketplace_url(config))
    if fetched is None:
        return
    path = cache_path(config)
    cache = as_object(read_json(path))
    cache["pins"] = fetched
    save_cache(path, cache)


def message(lines):
    """The JSON SessionStart answer: the lines for the user, and the same for the assistant."""
    context = "[update-notice] {} Mention this to the user once in your first reply.".format(
        " ".join(lines))
    return {
        "systemMessage": "\n".join(lines),
        "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": context},
    }


def notice_for(event):
    """The answer for a session start, or None when there is nothing new to say. It reads the
    cache only; the marketplace is asked by the detached copy."""
    cwd = event.get("cwd") or os.getcwd()
    config = config_dir()
    installed = installed_versions(config, cwd)
    if not installed:
        return None
    today = datetime.date.today().isoformat()
    path = cache_path(config)
    cache = as_object(read_json(path))
    if claim_day(os.path.dirname(path), today):
        start_refresh()
    found = notices(installed, as_object(cache.get("pins")), todays_shown(cache, today), today)
    # A mark that cannot be saved would repeat the notice at every start, so it is not shown.
    if not found or not record_shown(path, [key for key, _ in found], today):
        return None
    return message([line for _, line in found])


def main():
    # A hook that fails must never fail or block a session, so any error ends it quietly.
    try:
        if sys.argv[1:] == ["--refresh"]:
            refresh(config_dir())
            return
        answer = notice_for(json.load(sys.stdin))
    except Exception:
        return
    if answer is not None:
        print(json.dumps(answer))


if __name__ == "__main__":
    main()
