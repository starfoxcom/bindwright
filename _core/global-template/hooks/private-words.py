#!/usr/bin/env python3
"""PreToolUse guard: refuse a write that would publish a private word to a public GitHub repo.

The words are listed in ~/.bindwright/private-words.txt, one per line (UTF-8, a BOM and CRLF
accepted; blank lines and # comments ignored). Matching ignores case, and a word matches only
where no letter or digit touches its ends. A missing, unreadable or empty list exits 0 at once.

A shell command is read by the helper's parser, one simple command at a time, in order. A write
to GitHub is a git commit, a git tag that creates, a git notes add, append or edit, a gh pr, issue
or release change, a gh api call that changes, or a curl, wget or PowerShell web request with a
body or write method to a repo's API address. Its text is every word after the program, except the
repo and folder values, the address or endpoint, and the files it publishes, which are read instead.
A text built at run time is checked as its source; a $(cat FILE) substitution as the file. A
command the parser cannot read is checked as its raw text against the session folder's repo. Not
read: files a commit adds, text another program builds at run time, a command given as text to
another shell (bash -c "..."), gists, wikis, gh commands other than pr, issue, release and api, and
a folder change inside a subshell. MCP tools are checked by their text, browser text by its tab.

A repo is public when api.github.com says so for its address, asked without a login or the GitHub
CLI: a 200 with private false is public, and a 404 is hidden (a visitor cannot see it, so the write
passes). Public and hidden answers are kept for an hour; an older answer is used when GitHub gives
none. Requests use the system proxy settings, as any HTTPS client does.

A refusal is JSON on stdout (permissionDecision deny), exit 0; anything else is a silent exit 0.
"""

import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import namedtuple

LIST_PARTS = (".bindwright", "private-words.txt")
STATE_PARTS = (".bindwright", "private-words")
MAX_READ = 1_000_000
ANSWER_SECONDS = 3600
TABS_KEEP_SECONDS = 3 * 86400
HOOK_SECONDS = 25
PARSE_SECONDS = 15
LOOKUP_SECONDS = 4
API_TIMEOUT_SECONDS = 5
API_HOST = "api.github.com"
API_URL = "https://" + API_HOST + "/repos/{owner}/{name}"
API_PATH = API_HOST + "/repos/"
USER_AGENT = "bindwright-private-words"
NAME = r"[A-Za-z0-9_.-]+"
CACHED_STATES = ("public", "hidden")
BROWSER = "mcp__claude-in-chrome__"
OWNER_NAME = re.compile(r"(" + NAME + r")/(" + NAME + r")")
PAGE = re.compile(r"https://github\.com/(" + NAME + r")/(" + NAME + r")(?:[/?#]|\Z)")
TAB_LINE = re.compile(r'tabId (\d+): "[^\n]*" \("(https?://[^"\n]+)"\)')
WRITE_VERB = re.compile(r"(?:^|_)(?:create|update|edit|add|push|merge|submit|reply|comment|write|"
                        r"delete|close)(?:_|$)")
SESSION_ID = re.compile(r"[A-Za-z0-9-]{1,64}")
GITHUB_OWNERS = frozenset(
    "orgs users settings notifications search marketplace sponsors topics collections login "
    "features about explore apps enterprise codespaces new organizations".split())
QUICK_NAMES = ("git", "gh", "api.github.com")
QUICK_WORDS = ("commit", "tag", "notes", "pr", "issue", "release", "api")
FOLDER_COMMANDS = frozenset({"cd", "pushd", "set-location", "sl", "chdir"})
WRAPPERS = frozenset({"sudo", "env", "command", "time", "nohup", "nice", "xargs"})
POWERSHELL_HTTP = frozenset({"invoke-restmethod", "irm", "invoke-webrequest", "iwr"})
HTTP_PROGRAMS = frozenset({"curl", "wget"}) | POWERSHELL_HTTP
GIT_GLOBAL_VALUES = frozenset({"-C", "-c", "--git-dir", "--work-tree", "--namespace"})
GIT_MESSAGE_VALUES = frozenset({"-m", "--message", "-F", "--file", "-C", "-c", "-t", "--template",
                                "--author", "--date", "--cleanup", "--fixup", "--squash",
                                "--reuse-message", "--reedit-message", "--trailer"})
GIT_TAG_READS = frozenset({"-l", "--list", "-d", "--delete", "-v", "--verify", "-n", "--contains",
                           "--no-contains", "--merged", "--no-merged", "--points-at"})
GIT_NOTES_WRITES = frozenset({"add", "append", "edit"})
GH_ACTIONS = {
    "pr": frozenset({"create", "edit", "comment", "review", "merge", "close", "reopen", "ready"}),
    "issue": frozenset({"create", "edit", "comment", "close", "reopen"}),
    "release": frozenset({"create", "edit"}),
}
GH_VALUES = frozenset({"-R", "--repo", "-t", "--title", "-b", "--body", "-F", "--body-file",
                       "--notes-file", "-B", "--base", "-H", "--head", "-l", "--label", "-a",
                       "--assignee", "-m", "--milestone", "-p", "--project", "-r", "--reviewer",
                       "-T", "--template", "-n", "--notes", "-q", "--jq", "-s", "--state", "-S",
                       "--search", "-L", "--limit"})
REPO_FLAGS = frozenset({"-R", "--repo"})
GH_FILE_FLAGS = frozenset({"-F", "--body-file", "--notes-file"})
API_VALUES = frozenset({"-X", "--method", "-H", "--header", "-f", "--raw-field", "-F", "--field",
                        "--input", "-q", "--jq", "-t", "--template", "-p", "--preview",
                        "--hostname", "--cache"})
API_FIELD_FLAGS = frozenset({"-f", "--raw-field", "-F", "--field", "--input"})
HTTP_BODY_KINDS = {
    "-d": "data", "--data": "data", "--data-binary": "data", "--data-ascii": "data",
    "--data-raw": "data", "--data-urlencode": "data", "--json": "data", "--post-data": "data",
    "-Body": "data", "--form-string": "text", "-F": "form", "--form": "form", "-T": "file",
    "--upload-file": "file", "--post-file": "file", "-InFile": "file"}
HTTP_METHOD_FLAGS = frozenset({"-X", "--request", "--method", "-Method"})
HTTP_WRITE_METHODS = frozenset({"POST", "PATCH", "PUT"})
HTTP_VALUES = (frozenset(HTTP_BODY_KINDS) | HTTP_METHOD_FLAGS | frozenset({
    "-H", "--header", "-o", "--output", "-u", "-A", "-e", "--url", "-Uri", "-ContentType",
    "-Headers"}))
# PowerShell reads its options in any case.
POWERSHELL_FLAGS = {flag.lower(): flag for flag in HTTP_VALUES if flag[1:2].isupper()
                    and len(flag) > 2}
Option = namedtuple("Option", "flag value at")
# text: what the write publishes. resolve: gives its repos. blank: the paths it names. rewritable:
# a body file is among them. unread: one of its bodies could not be read.
Write = namedtuple("Write", "text resolve blank rewritable unread")


# Path helpers generated from tools/guard_paths.py in Bindwright's repo by
# tools/sync_guard_paths.py: edit them there, not here.


def real_path(path):
    return os.path.normcase(os.path.realpath(path))


def resolved(entry):
    """`entry` resolved, or None when it cannot be, as Windows reports for a share that refuses the
    sign-in; such a folder is never searched."""
    try:
        return real_path(entry)
    except OSError:
        return None


def is_within(folder, top):
    """Whether `folder` is `top` or below it; two paths on different drives never are."""
    try:
        return os.path.commonpath([folder, top]) == top
    except ValueError:
        return False


def repo_folder(start, follow_links=True):
    """The top folder of the outermost repo holding `start`, resolved, where a repo, or the one a
    submodule sits in, could ship its own programs. A repo at the home folder or above it holds
    the user's own installs and does not count, unless the home folder is unknown. Outside a
    repo it is `start` itself, or None when `start` is the home folder or above it. With
    `follow_links` false, the folders walked are the ones `start` was reached through. The walk
    keeps each folder's own spelling, so a folder Windows marks case-sensitive still finds its
    `.git`; only the folder given back is case-folded, for comparing."""
    home = os.path.expanduser("~")
    home = real_path(home) if os.path.isabs(home) else None
    folder = os.path.realpath(start) if follow_links else os.path.abspath(start)
    top, first = None, True
    while True:
        real = real_path(folder)
        counts = not (home and is_within(home, real))
        if counts and (first or os.path.exists(os.path.join(folder, ".git"))):
            top = real
        parent, first = os.path.dirname(folder), False
        if parent == folder:
            return top
        folder = parent


def trusted_folders(session):
    """The absolute PATH folders a repo cannot have shipped a program in, or None when the folders
    cannot be read, as when the current folder was deleted. A PATH folder that is relative (a `.`),
    is the session folder or the current folder, or sits in a folder repo_folder gives for the
    session folder, as reached or with its links followed, is skipped, and Windows's search of the
    current folder first is switched off.
    Every program a guard runs is found here, always from the session folder, never from a repo
    root found later, so every guard trusts the same folders."""
    os.environ["NoDefaultCurrentDirectoryInExePath"] = "1"
    try:
        here = {real_path(place) for place in (session, os.getcwd())}
        repos = {repo_folder(session), repo_folder(session, follow_links=False)} - {None}
    except OSError:
        return None
    folders = {entry: resolved(entry) for entry in os.environ.get("PATH", "").split(os.pathsep)
               if os.path.isabs(entry)}
    return [entry for entry, real in folders.items()
            if real and real not in here and not any(is_within(real, repo) for repo in repos)]


# End of the generated path helpers.


def home_path(*parts):
    return os.path.join(os.path.expanduser("~"), *parts)


def load_words():
    """One pattern matching every listed word, or None when the list is missing or empty."""
    try:
        with open(home_path(*LIST_PARTS), "rb") as handle:
            text = handle.read().decode("utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return None
    entries = []
    for line in text.splitlines():
        entry = line.strip()
        if entry and not entry.startswith("#"):
            entries.append(r"\s+".join(re.escape(part) for part in entry.split()))
    if not entries:
        return None
    edge, alternatives = r"[^\W_]", "|".join(entries)
    return re.compile(rf"(?<!{edge})(?:{alternatives})(?!{edge})", re.IGNORECASE)


def read_event():
    try:
        event = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))
    except (OSError, ValueError):
        return None
    return event if isinstance(event, dict) else None


def strings(value):
    """Every string inside a value, nested lists and dicts included."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        value = list(value.values())
    if isinstance(value, list):
        return [text for item in value for text in strings(item)]
    return []


def read_json(path):
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def save(path, data):
    """Writes data through a temp file beside path; a folder that cannot be written is skipped."""
    try:
        folder = os.path.dirname(path)
        os.makedirs(folder, exist_ok=True)
        handle, temp = tempfile.mkstemp(dir=folder)
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(data, stream)
        os.replace(temp, path)
    except OSError:
        pass


def program(name, session):
    """The path of a program in a folder no repo can have shipped, or None."""
    folders = trusted_folders(session)
    if not folders:
        return None
    return shutil.which(name, path=os.pathsep.join(folders))


def run(args, timeout, data=b""):
    """(exit code, stdout, stderr) of a program fed data, or None when it cannot run in time."""
    try:
        done = subprocess.run(args, input=data, capture_output=True, timeout=timeout, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return (done.returncode, done.stdout.decode("utf-8", "replace"),
            done.stderr.decode("utf-8", "replace"))


def fetch_answer(owner, name, timeout):
    """(HTTP status, body) of the repo's API address, or None when no answer comes back in time."""
    request = urllib.request.Request(API_URL.format(owner=owner, name=name),
                                     headers={"User-Agent": USER_AGENT})
    opener = urllib.request.build_opener(SameHostRedirects)
    try:
        with opener.open(request, timeout=timeout) as response:
            return response.status, response.read(MAX_READ)
    except urllib.error.HTTPError as error:
        return error.code, b""
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError):
        return None


def repo_visibility(repo, timeout):
    """'public', 'hidden' or 'private', or None when there is no answer and nothing is saved."""
    key = "/".join(repo).lower()
    path = home_path(*STATE_PARTS, "visibility.json")
    cache = read_json(path)
    entry = cache.get(key) if isinstance(cache.get(key), dict) else {}
    cached = entry.get("visibility") if entry.get("visibility") in CACHED_STATES else None
    stamp = entry.get("at")
    if cached and isinstance(stamp, (int, float)) and time.time() - stamp < ANSWER_SECONDS:
        return cached
    state = answer_state(fetch_answer(repo[0], repo[1], timeout))
    if state is None:
        return cached
    if state in CACHED_STATES:
        cache[key] = {"visibility": state, "at": time.time()}
        save(path, cache)
    return state


def page_repo(address):
    """The (owner, name) of the github.com repo a page address is in, or None."""
    match = PAGE.match(address) if isinstance(address, str) else None
    if match is None or match.group(1).lower() in GITHUB_OWNERS:
        return None
    return (match.group(1), match.group(2))


def entry_text(name, args):
    """The text a browser entry puts into a page, or None when it puts none."""
    if name == "computer" and args.get("action") == "type":
        return args.get("text")
    if name == "form_input":
        return args.get("value")
    return args.get("text") if name == "javascript_tool" else None


def saved_tabs(session_id):
    """The page address each tab id of this session listed, or {} when none is known."""
    if not (isinstance(session_id, str) and SESSION_ID.fullmatch(session_id)):
        return {}
    return read_json(home_path(*STATE_PARTS, f"tabs-{session_id}.json"))


class SameHostRedirects(urllib.request.HTTPRedirectHandler):
    """Follows a redirect only to the API host, which is where a renamed repo's address moves."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if target.scheme != "https" or target.hostname != API_HOST:
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def answer_state(answer):
    """'public', 'private' or 'hidden' for an answer from GitHub, or None when it says nothing."""
    if answer is None:
        return None
    status, body = answer
    if status == 404:
        return "hidden"
    if status != 200:
        return None
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("private"), bool):
        return None
    return "private" if data["private"] else "public"


def remember_tabs(event):
    """Saves the page address of each tab a tab listing shows, for this session's later calls."""
    name, session_id = event.get("tool_name"), event.get("session_id")
    if not (isinstance(name, str) and name.startswith(BROWSER)):
        return
    if not (isinstance(session_id, str) and SESSION_ID.fullmatch(session_id)):
        return
    text = "\n".join(strings(event.get("tool_response")))
    found = {match.group(1): match.group(2) for match in TAB_LINE.finditer(text)}
    if not found:
        return
    path = home_path(*STATE_PARTS, f"tabs-{session_id}.json")
    tabs = read_json(path)
    tabs.update(found)
    save(path, tabs)
    prune_folder(os.path.dirname(path))


def prune_folder(folder):
    """Deletes the state files not written for three days."""
    limit = time.time() - TABS_KEEP_SECONDS
    try:
        for name in os.listdir(folder):
            path = os.path.join(folder, name)
            if os.path.getmtime(path) < limit:
                os.remove(path)
    except OSError:
        pass


def seconds_left(deadline, limit):
    """The timeout of a step that may take up to limit seconds, cut short by the deadline."""
    return max(0.1, min(limit, deadline - time.monotonic()))


def may_write(command):
    """Whether a command names git, gh or the GitHub API with a word a write uses."""
    text = command.lower()
    return any(name in text for name in QUICK_NAMES) and any(word in text for word in QUICK_WORDS)


def parser_script():
    """The helper's shell parser: BINDWRIGHT_HELPER's copy, else the one setup installed."""
    helper = home_path(".bindwright", "helper")
    folders = [os.environ["BINDWRIGHT_HELPER"]] if os.environ.get("BINDWRIGHT_HELPER") else [
        os.path.join(helper, "node_modules", "bindwright"),
        os.path.join(helper, "python", "bindwright")]
    scripts = [os.path.join(folder, "hooks", "shell-words.mjs") for folder in folders]
    return next((script for script in scripts if os.path.isfile(script)), None)


def parse_result(result):
    """The parser's object when it is well formed, else None."""
    try:
        data = json.loads(result[1]) if result and result[0] == 0 else None
    except ValueError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("assignments"), list):
        return None
    commands = data.get("commands")
    if not isinstance(commands, list) or not all(
            isinstance(words, list) and all(isinstance(word, (str, dict)) for word in words)
            for words in commands):
        return None
    return data


def parse_shell(command, shell, look):
    """(the line's simple commands as word lists, its assignments, why it was not read or None)."""
    node, script = program("node", look.session), parser_script()
    if node is None or script is None:
        return None, [], NO_NODE if node is None else NO_PARSER
    result = run([node, script, shell], seconds_left(look.deadline, PARSE_SECONDS),
                 command.encode("utf-8"))
    data = parse_result(result)
    if data is None:
        return None, [], BROKEN
    if data.get("error"):
        return None, [], UNREAD
    return data["commands"], data["assignments"], None


def line_env(assignments):
    """The variables the line sets, by name, with the literal value each is set to."""
    env = {}
    for item in assignments:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            value = item.get("value")
            value = value.get("dynamic") if isinstance(value, dict) else value
            name = item["name"].split(":")[-1].upper()
            env[name] = value.strip("\"'") if isinstance(value, str) else None
    return env


def api_address(word):
    """The text of a word holding a GitHub API repo address, or None."""
    text = word_texts(word)[0]
    return text if API_PATH in text else None


def is_option(word):
    return isinstance(word, str) and len(word) > 1 and word.startswith("-")


def command_name(words):
    """The lower-case program a command runs, without a Windows extension ('' if built)."""
    if not words or not isinstance(words[0], str):
        return ""
    root, extension = os.path.splitext(os.path.basename(words[0].replace("\\", "/")).lower())
    return root if extension in (".exe", ".cmd", ".bat", ".com") else root + extension


def unwrap(words):
    """(the words after leading wrappers, options and VAR=value words, and those variables)."""
    own = {}
    while words:
        head = words[0]
        if isinstance(head, str) and "=" in head and head.split("=", 1)[0].isidentifier():
            name, value = head.split("=", 1)
            own[name] = value
        elif not (is_option(head) or command_name(words) in WRAPPERS):
            break
        words = words[1:]
    return words, own


def word_texts(word):
    """The text a word puts on a command: its value, or the source of a word built at run time."""
    if isinstance(word, str):
        return [word]
    braces = word.get("braces") if isinstance(word.get("braces"), list) else []
    return [str(word.get("dynamic", "")), *(str(part) for part in braces)]


def substituted_file(word):
    """The file a $(cat FILE), $(< FILE) or $(Get-Content FILE) substitution reads, or None."""
    if not isinstance(word, dict):
        return None
    inner = str(word.get("dynamic", "")).strip("\"'")
    parts = inner[2:-1].split() if inner.startswith("$(") and inner.endswith(")") else []
    names = ("cat", "<", "Get-Content", "gc", "type")
    return parts[1] if len(parts) == 2 and parts[0] in names else None


def expand_path(text):
    """A path with ~ at the home folder and, on Windows, a Git Bash drive (/c/x) as C:/x."""
    if text.startswith("~"):
        return os.path.expanduser(text)
    drive = len(text) >= 2 and text[0] == "/" and text[1].isalpha() and text[2:3] in ("", "/")
    if os.name == "nt" and drive:
        return text[1].upper() + ":" + text[2:]
    return text


def change_folder(folder, args):
    """The folder after cd, pushd, Set-Location or chdir; None when the target is not literal."""
    target = next((word for word in args if not is_option(word)), None)
    if folder is None or not isinstance(target, str):
        return None
    return os.path.normpath(os.path.join(folder, expand_path(target)))


def take_next(args, index, options, flag):
    """Records an option whose value is the next word; returns the index after that word."""
    value_at = index + 1
    options.append(Option(flag, args[value_at] if value_at < len(args) else None, value_at))
    return value_at + 1


def take_option(args, index, options, value_flags, clusters=True):
    """Records the option at index and its value, attached or next; returns the next index."""
    word = args[index]
    if word.startswith("--") and "=" in word:
        flag, value = word.split("=", 1)
        options.append(Option(flag, value, index))
        return index + 1
    if word in value_flags:
        return take_next(args, index, options, word)
    if clusters and not word.startswith("--"):
        for offset, letter in enumerate(word[1:]):
            flag = "-" + letter
            if flag in value_flags:
                if word[offset + 2:]:
                    options.append(Option(flag, word[offset + 2:], index))
                    return index + 1
                return take_next(args, index, options, flag)
    options.append(Option(word, None, index))
    return index + 1


def scan(args, value_flags, clusters=True):
    """(options, plain): the options with their values, and the index of each other word."""
    options, plain, index = [], [], 0
    while index < len(args):
        if args[index] == "--":
            plain.extend(range(index + 1, len(args)))
            break
        if is_option(args[index]):
            index = take_option(args, index, options, value_flags, clusters)
        else:
            plain.append(index)
            index += 1
    return options, plain


def git_globals(args):
    """(git's options before its subcommand, the index of the subcommand)."""
    options, index = [], 0
    while index < len(args) and is_option(args[index]):
        index = take_option(args, index, options, GIT_GLOBAL_VALUES)
    return options, index


def git_folder(folder, options):
    """The folder a git command runs in: each -C moves the folder it was given."""
    for option in options:
        if option.flag == "-C":
            folder = (change_folder(folder, [option.value]) if folder is not None and isinstance(
                option.value, str) else None)
    return folder


def git_creates(subcommand, rest):
    """Whether a git command other than commit makes a tag or a note; a built subcommand counts."""
    if not isinstance(subcommand, str):
        return subcommand is not None
    if subcommand == "tag":
        return bool(rest) and not any(
            isinstance(word, str) and (word in GIT_TAG_READS or (
                word.startswith("-n") and word[2:].isdigit()))
            for word in rest)
    verb = next((word for word in rest if not is_option(word)), None)
    return subcommand == "notes" and verb is not None and (
        not isinstance(verb, str) or verb in GIT_NOTES_WRITES)


def origin_of(folder):
    """The resolver of the repos a folder's remotes name."""
    return lambda look: look.origin(folder)


def fixed(repo):
    """A resolver that always gives repo, or no repo when it is None."""
    return lambda look: [repo] if repo else []


def repo_resolver(owner, name):
    """The resolver of the repo owner and name, or of an unknown repo when either is no name."""
    if not all(re.fullmatch(NAME, part) for part in (owner, name)):
        return lambda look: [None]
    return lambda look: [(owner, name)]


def named_repo(value):
    """The resolver of the repo a value names, nothing for a host other than github.com."""
    parsed = repo_from(value.lstrip("=")) if isinstance(value, str) else None
    if parsed is None:
        return lambda look: [None]
    host, owner, name = parsed
    return repo_resolver(owner, name) if host == "github.com" else (lambda look: [])


def address_repo(address):
    """The resolver of the repo a GitHub API address names."""
    parts = urllib.parse.urlsplit(address.strip("\"'")).path.split("/")
    if len(parts) < 4 or parts[1] != "repos":
        return lambda look: [None]
    return repo_resolver(parts[2], parts[3])


def read_file(folder, path):
    """The first MAX_READ characters of a file a command names, or None when unreadable."""
    if folder is None:
        return None
    try:
        with open(os.path.join(folder, expand_path(path)), "rb") as handle:
            return handle.read(MAX_READ).decode("utf-8", "replace")
    except OSError:
        return None


def build_write(args, skipped, paths, folder, resolve):
    """The Write of a command: the text of its words not skipped, and of the files it publishes."""
    texts, blank = [], []
    for index, word in enumerate(args):
        if index in skipped:
            blank.extend([word] if isinstance(word, str) else [])
            continue
        texts.extend(word_texts(word))
        if substituted_file(word) is not None:
            paths.append(substituted_file(word))
    contents = [read_file(folder, path) if isinstance(path, str) and path != "-" else None
                for path in paths]
    read = [text for text in contents if text is not None]
    return Write("\n".join(texts + read), resolve, blank, bool(paths), len(read) < len(paths))


def git_write(args, folder):
    """The Write of a git commit, or of a git tag or notes that creates something; else None."""
    options, at = git_globals(args)
    subcommand, rest = (args[at] if at < len(args) else None), args[at + 1:]
    folder = git_folder(folder, options)
    is_commit = subcommand == "commit"
    if not is_commit and not git_creates(subcommand, rest):
        return None
    message_options, plain = scan(rest, GIT_MESSAGE_VALUES)
    skipped, paths = set(plain) if is_commit else set(), []
    for option in message_options:
        if option.flag in ("-F", "--file"):
            skipped.add(option.at)
            paths.append(option.value)
    return build_write(rest, skipped, paths, folder, origin_of(folder))


def gh_repo_target(options, args, plain, folder, env):
    """(resolver, index of the naming word): --repo, else GH_REPO, else a URL, else the folder."""
    repo = next((option for option in options if option.flag in REPO_FLAGS), None)
    if repo is not None:
        return named_repo(repo.value), repo.at
    if "GH_REPO" in env:
        return named_repo(env["GH_REPO"]), None
    for index in plain:
        word = args[index]
        if isinstance(word, str) and "github.com" in word and repo_from(word) is not None:
            return named_repo(word), index
    return origin_of(folder), None


def gh_write(args, folder, env):
    """The Write of a gh pr, issue or release change, or of a gh api call; else None."""
    if args[:1] == ["api"]:
        return api_write(args[1:], folder)
    sub, action = (args + [None, None])[:2]
    if not (isinstance(sub, str) and isinstance(action, str) and action in GH_ACTIONS.get(sub, ())):
        return None
    options, plain = scan(args, GH_VALUES)
    resolve, named_at = gh_repo_target(options, args, plain, folder, env)
    skipped, paths = {0, 1} | ({named_at} if named_at is not None else set()), []
    for option in options:
        if option.flag in GH_FILE_FLAGS:
            skipped.add(option.at)
            paths.append(option.value)
    return build_write(args, skipped, paths, folder, resolve)


def api_target(endpoint, folder):
    """The resolver of the repo a gh api endpoint names; None for an endpoint not covered."""
    if not isinstance(endpoint, str):
        return lambda look: [None]
    path = endpoint.split(API_HOST + "/", 1)[-1].lstrip("/").split("?")[0]
    if path == "graphql":
        return origin_of(folder)
    parts = path.split("/")
    if len(parts) < 3 or parts[0] != "repos":
        return None
    if "{" in parts[1] or "{" in parts[2]:
        return origin_of(folder)
    return repo_resolver(parts[1], parts[2])


def api_write(args, folder):
    """The Write of a gh api call that changes a repo; an endpoint not covered is left alone."""
    options, plain = scan(args, API_VALUES)
    if not plain:
        return None
    endpoint = args[plain[0]]
    resolve = api_target(endpoint, folder)
    methods = [option.value for option in options if option.flag in ("-X", "--method")]
    if endpoint == "graphql":
        writes = any(isinstance(word, str) and "mutation" in word.lower() for word in args)
    elif methods:
        writes = any(not isinstance(method, str) or method.upper() != "GET" for method in methods)
    else:
        writes = any(option.flag in API_FIELD_FLAGS for option in options)
    if resolve is None or not writes:
        return None
    skipped, paths = {plain[0]}, []
    for option in options:
        path = option.value if option.flag == "--input" else None
        value = option.value if isinstance(option.value, str) else ""
        if option.flag in ("-F", "--field") and "=@" in value:
            path = option.value.split("=@", 1)[1]
        if path is not None:
            skipped.add(option.at)
            paths.append(path)
    return build_write(args, skipped, paths, folder, resolve)


def http_write(name, args, folder):
    """The Write of a web request with a body or write method to a repo's API address; else None."""
    at = next((index for index, word in enumerate(args) if api_address(word) is not None), None)
    if at is None:
        return None
    is_powershell = name in POWERSHELL_HTTP
    if is_powershell:
        args = [POWERSHELL_FLAGS.get(word.lower(), word) if isinstance(word, str) else word
                for word in args]
    options, _ = scan(args, HTTP_VALUES, not is_powershell)
    methods = [option.value for option in options if option.flag in HTTP_METHOD_FLAGS]
    writes = any(option.flag in HTTP_BODY_KINDS for option in options) or any(
        not isinstance(method, str) or method.upper() in HTTP_WRITE_METHODS for method in methods)
    if not writes:
        return None
    skipped, paths = {at}, []
    for option in options:
        kind, value = HTTP_BODY_KINDS.get(option.flag), option.value
        path = value if kind == "file" else None
        if kind == "form" and isinstance(value, str):
            path = next((value.split(marker, 1)[1] for marker in ("=@", "=<")
                         if marker in value), None)
        if kind == "data" and isinstance(value, str) and value.startswith("@"):
            path = value[1:]
        if path is not None:
            skipped.add(option.at)
            paths.append(path)
    return build_write(args, skipped, paths, folder, address_repo(api_address(args[at])))


def without_paths(raw, words):
    """The raw command without the paths among words; a bare name stays, since the text may hold
    the same name."""
    for word in words:
        if "/" in word or "\\" in word:
            raw = raw.replace(word, " ")
    return raw


def write_pairs(write, raw, cleared):
    """The (text, resolve, note) checks of one write. The raw command is checked too when it may
    hold the body itself: one read from stdin, or a file this command may be writing."""
    pairs = [(write.text, write.resolve, "")]
    if write.unread or (write.rewritable and ">" in raw.replace("2>", "")):
        pairs.append((without_paths(raw, write.blank + cleared), write.resolve, ""))
    return pairs


def shell_plan(command, shell, look):
    """The (text, resolve, note) checks of a shell command that may write to GitHub."""
    commands, assignments, note = parse_shell(command, shell, look)
    if note is not None:
        return [(command, origin_of(look.session), note)]
    env = line_env(assignments)
    pairs, folder, cleared = [], look.session, []
    for words in commands:
        words, own = unwrap(words)
        name, args = command_name(words), words[1:]
        if name in FOLDER_COMMANDS:
            cleared.extend(word for word in args if isinstance(word, str))
            folder = change_folder(folder, args)
            continue
        write = None
        if name == "git":
            write = git_write(args, folder)
        elif name == "gh":
            write = gh_write(args, folder, {**env, **own})
        elif name in HTTP_PROGRAMS:
            write = http_write(name, args, folder)
        if write is not None:
            pairs.extend(write_pairs(write, command, cleared))
    return pairs


NO_NODE = "Node 18 or later is not on PATH: install Node, then run /bindwright:update"
NO_PARSER = "Bindwright's helper is missing: run /bindwright:update to install it"
BROKEN = "the parser gave no reading"
UNREAD = "the parser found syntax it cannot read"


def repo_from(text):
    """(host, owner, name) of a repo named as owner/name, a host path or a URL, or None."""
    value = text.strip("\"'")
    if "://" in value:
        value = value.split("://", 1)[1]
    elif "@" in value and ":" in value.split("/")[0]:
        value = value.split("@", 1)[1].replace(":", "/", 1)
    if OWNER_NAME.fullmatch(value):
        value = "github.com/" + value
    host, _, path = value.partition("/")
    parts = path.split("/")
    if "." not in host or len(parts) < 2:
        return None
    name = parts[1][:-4] if parts[1].endswith(".git") else parts[1]
    return host.lower(), parts[0], name


def origin_repos(folder, session, deadline):
    """The github.com repos a folder's remotes name: origin's, else all; [None] when unknown."""
    if folder is None or not os.path.isdir(folder):
        return [None]
    git = program("git", session)
    timeout = seconds_left(deadline, LOOKUP_SECONDS)
    result = run([git, "-C", folder, "remote", "-v"], timeout) if git else None
    if result is None:
        return [None]
    if result[0] != 0:
        return []
    remotes = {}
    for line in result[1].splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[-1] == "(fetch)":
            remotes.setdefault(parts[0], parts[1])
    urls = [remotes["origin"]] if "origin" in remotes else list(remotes.values())
    repos = [repo_from(url) for url in urls]
    return list(dict.fromkeys((repo[1], repo[2]) for repo in repos
                              if repo is not None and repo[0] == "github.com"))


class Lookups:
    """The folder and repo lookups of one hook run; each one is asked at most once."""

    def __init__(self, session, deadline):
        self.session = session
        self.deadline = deadline
        self.origins = {}
        self.states = {}

    def origin(self, folder):
        """The repos a folder's remotes name, as origin_repos gives them."""
        if folder not in self.origins:
            self.origins[folder] = origin_repos(folder, self.session, self.deadline)
        return self.origins[folder]

    def state(self, repo):
        """The visibility of a repo, as repo_visibility gives it."""
        if repo not in self.states:
            timeout = seconds_left(self.deadline, API_TIMEOUT_SECONDS)
            self.states[repo] = repo_visibility(repo, timeout)
        return self.states[repo]


def with_note(reason, note):
    """The refusal, with the reason the command could not be read when it was not read."""
    if not note:
        return reason
    return reason + (" The command could not be read (" + note + "), so its text was"
                     " checked as it is: write it as plain commands.")


def repo_reason(word, repo, note, look):
    """Why a write that publishes word to repo is refused, or None when it may run."""
    if repo is None:
        return with_note("BLOCKED (private words): `" + word + "` is in this text, and it"
                         " is not clear which repo it goes to.", note)
    if not all(re.fullmatch(NAME, part) for part in repo):
        return None
    state, slug = look.state(repo), "/".join(repo)
    if state == "public":
        return with_note("BLOCKED (private words): `" + word + "` is in this text and " + slug
                         + " is a public repo. Describe it by role instead, such as `a downstream"
                         " project`. The words are listed in ~/.bindwright/private-words.txt.",
                         note)
    if state is None:
        return with_note("BLOCKED (private words): `" + word + "` is in this text, and GitHub could"
                         " not be asked whether " + slug + " is public. Try again once it answers."
                         " The words are listed in ~/.bindwright/private-words.txt.", note)
    return None


def browser_plan(short, tool_input, session_id):
    """The (text, resolve, note) checks for typed browser text, each with its tab's page repo."""
    pages = saved_tabs(session_id)
    entries = tool_input.get("actions") if short == "browser_batch" else [
        {"name": short, "input": tool_input}]
    pairs = []
    for entry in entries if isinstance(entries, list) else []:
        args = entry.get("input") if isinstance(entry, dict) else None
        if not isinstance(args, dict):
            continue
        tab, name = str(args.get("tabId")), entry.get("name")
        if name == "navigate":
            url = args.get("url")
            pages[tab] = None
            if isinstance(url, str):
                pages[tab] = url if "://" in url else "https://" + url
            continue
        text = entry_text(name, args)
        if isinstance(text, str):
            pairs.append((text, fixed(page_repo(pages.get(tab))), ""))
    return pairs


def mcp_plan(name, tool_input):
    """The (text, resolve, note) checks for an MCP tool that writes to owner's repo."""
    owner, repo = tool_input.get("owner"), tool_input.get("repo")
    if not (isinstance(owner, str) and isinstance(repo, str)):
        return []
    if not WRITE_VERB.search(name.rsplit("__", 1)[-1]):
        return []
    target = fixed((owner, repo))
    return [(text, target, "") for key, value in tool_input.items()
            if key not in ("owner", "repo") for text in strings(value)]


def plan_for(event, look):
    """The (text, resolve, note) checks for the text a tool call publishes, if any."""
    name, tool_input = event.get("tool_name"), event.get("tool_input")
    if not isinstance(name, str) or not isinstance(tool_input, dict):
        return []
    if name in ("Bash", "PowerShell"):
        command = tool_input.get("command")
        if not isinstance(command, str) or not may_write(command):
            return []
        return shell_plan(command, "powershell" if name == "PowerShell" else "bash", look)
    if name.startswith(BROWSER):
        return browser_plan(name[len(BROWSER):], tool_input, event.get("session_id"))
    if name.startswith("mcp__"):
        return mcp_plan(name, tool_input)
    return []


def refusal(words, event, look):
    """The reason a tool call is refused, or None when it may run."""
    for text, resolve, note in plan_for(event, look):
        found = words.search(text)
        for repo in (resolve(look) if found else []):
            reason = repo_reason(found.group(0), repo, note, look)
            if reason:
                return reason
    return None


def main():
    words = load_words()
    if words is None:
        return
    event = read_event()
    if event is None:
        return
    if event.get("hook_event_name") == "PostToolUse":
        remember_tabs(event)
        return
    cwd = event.get("cwd")
    reason = refusal(words, event, Lookups(cwd if isinstance(cwd, str) and cwd else os.getcwd(),
                                           time.monotonic() + HOOK_SECONDS))
    if reason:
        sys.stdout.write(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    main()
