#!/usr/bin/env python3
"""PreToolUse guard: refuse a write that would publish a private word to a public GitHub repo.

The words are listed in ~/.bindwright/private-words.txt, one per line (UTF-8, a BOM and CRLF
accepted; blank lines and # comments ignored). Matching ignores case, and a word matches only
where no letter or digit touches its ends. A missing, unreadable or empty list exits 0 at once.

Checked: shell writes to GitHub, MCP tools that write to a repo, and text typed or run on a
github.com page. A path is left out of the checked text only when it is a file the command
publishes (a body or input file), a repo or folder value, or a bare path argument; a path inside
a message is checked. Not read: files a commit adds, text built at run time, gists, wikis, and a
body piped on stdin.

A repo is public when api.github.com says so for its address, asked without a login or the GitHub
CLI: a 200 with private false is public, and a 404 is hidden (a visitor cannot see it, so the write
passes). Public and hidden answers are kept for an hour; an older answer is used when GitHub gives
none. Requests use the system proxy settings, as any HTTPS client does.

A refusal is JSON on stdout (permissionDecision deny), exit 0; anything else is a silent exit 0.
"""

import functools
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

LIST_PARTS = (".bindwright", "private-words.txt")
STATE_PARTS = (".bindwright", "private-words")
MAX_READ = 1_000_000
ANSWER_SECONDS = 3600
TABS_KEEP_SECONDS = 3 * 86400
TIMEOUT_SECONDS = 8
API_TIMEOUT_SECONDS = 5
API_HOST = "api.github.com"
API_URL = "https://" + API_HOST + "/repos/{owner}/{name}"
USER_AGENT = "bindwright-private-words"
NAME = r"[A-Za-z0-9_.-]+"
CACHED_STATES = ("public", "hidden")
BROWSER = "mcp__claude-in-chrome__"
# A flag value: a quoted string, or a word that ends at a blank, a ) or the end.
VALUE = r"(\"[^\"\n]*\"|'[^'\n]*'|[^\s=\"')]+(?=[\s)]|\Z))"
FILE_FLAG = re.compile(r"(?<!\S)(?:--body-file|--notes-file|--file|--input|-InFile|-File|-F)"
                       r"(?:\s+|[=:])" + VALUE)
FIELD_FILE = re.compile(r"(?<!\S)(?:-F|--field|-d|--data|--data-binary)(?:\s+|=)"
                        r"(?:[\w.-]+=)?@(\"[^\"\n]*\"|[^\s\"')]+)")
SUBSTITUTION = re.compile(r"\$\(\s*(?:cat\s+|<\s*|Get-Content\s+)" + VALUE)
REPO_FLAG = re.compile(r"(?<!\S)(?:--repo|-R)(?:\s+|=)" + VALUE)
GIT_DIR = re.compile(r"(?<!\S)git\s+-C\s+" + VALUE)
CD_FIRST = re.compile(r"\A\s*cd\s+" + VALUE)
# One token of a command: a blank run, a double-quoted string with backslash escapes, a
# single-quoted string, or a run of other characters. An unclosed quote runs to the end.
TOKEN = re.compile(r"\s+|\"(?:[^\"\\]|\\.?)*(?:\"|\Z)|'[^']*(?:'|\Z)|[^\s\"']+", re.DOTALL)
# A flag whose value is text to publish, so a value that starts like a path is still checked.
MESSAGE_FLAG = re.compile(r"-\w*m|-[btn]|--(?:message|body|title|notes|subject)=?|-Body:?",
                          re.IGNORECASE)
ANCHOR_START = re.compile(r"(?:[A-Za-z]:|[/~\\]|\.\.?[/\\])")
API_CONTEXT = re.compile(r"\bgh\s+api\b|api\.github\.com", re.IGNORECASE)
API_REPO = re.compile(r"repos/(" + NAME + r")/(" + NAME + r")")
GITHUB_URL = re.compile(r"github\.com[:/](" + NAME + r")/(" + NAME + r")")
OWNER_NAME = re.compile(r"(" + NAME + r")/(" + NAME + r")")
PAGE = re.compile(r"https://github\.com/(" + NAME + r")/(" + NAME + r")(?:[/?#]|\Z)")
TAB_LINE = re.compile(r'tabId (\d+): "[^\n]*" \("(https?://[^"\n]+)"\)')
SEPARATORS = re.compile(r"&&|\|\||[;|&\n]")
WRITE_VERB = re.compile(r"(?:^|_)(?:create|update|edit|add|push|merge|submit|reply|comment|write|"
                        r"delete|close)(?:_|$)")
SESSION_ID = re.compile(r"[A-Za-z0-9-]{1,64}")
GIT_WRITES = {"commit", "tag", "notes"}
GH_TARGETS = {"pr", "issue", "release"}
GH_ACTIONS = {"create", "edit", "comment", "review", "merge", "close", "reopen"}
API_FLAGS = {"--field", "--raw-field", "--input"}
API_METHOD = re.compile(r"(?:-X|--method=)(?:POST|PATCH|PUT)", re.IGNORECASE)
API_METHODS = {"POST", "PATCH", "PUT"}
HTTP_PROGRAMS = {"curl", "invoke-restmethod", "invoke-webrequest"}
GITHUB_OWNERS = frozenset(
    "orgs users settings notifications search marketplace sponsors topics collections login "
    "features about explore apps enterprise codespaces new organizations".split())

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


def run(args):
    """(exit code, stdout, stderr) of a program, or None when it cannot run in time."""
    try:
        done = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                              timeout=TIMEOUT_SECONDS, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return (done.returncode, done.stdout.decode("utf-8", "replace"),
            done.stderr.decode("utf-8", "replace"))


def parse_repo(text):
    """(owner, name) from owner/name or a github.com address, .git dropped, or None."""
    value = text.strip("\"'")
    match = GITHUB_URL.search(value) or OWNER_NAME.fullmatch(value)
    if match is None:
        return None
    name = match.group(2)
    return (match.group(1), name[:-4] if name.endswith(".git") else name)


def program_name(token):
    name = token.replace("\\", "/").rsplit("/", 1)[-1].lower()
    return name[:-4] if name.endswith(".exe") else name


def git_subcommand(tokens, index):
    """The first word from index on that is not one of git's own options (-C dir, -c key=value)."""
    while index < len(tokens) and tokens[index].startswith("-"):
        index += 2 if tokens[index] in ("-C", "-c") else 1
    return tokens[index] if index < len(tokens) else None


def git_writes_at(tokens, index):
    return program_name(tokens[index]) == "git" and git_subcommand(tokens, index + 1) in GIT_WRITES


def has_git_write(segments):
    return any(git_writes_at(tokens, index) for tokens in segments for index in range(len(tokens)))


def api_write(tokens):
    """Whether the words hold a gh api field or input flag, or a POST, PATCH or PUT method."""
    for token, following in zip(tokens, tokens[1:] + [""]):
        if token.startswith(("-f", "-F")) or token in API_FLAGS or API_METHOD.fullmatch(token):
            return True
        if token in ("-X", "--method") and following.upper() in API_METHODS:
            return True
    return False


def segment_writes(tokens):
    """Whether one command of a shell line writes to GitHub. Each word is read a bounded way."""
    if any(git_writes_at(tokens, index) for index in range(len(tokens))):
        return True
    github_api = any("api.github.com" in token for token in tokens)
    gh_api = api_write(tokens)
    for index, token in enumerate(tokens):
        kind, window = program_name(token), tokens[index + 1:index + 7]
        pairs = zip(window, window[1:])
        if kind == "gh" and any(a in GH_TARGETS and b in GH_ACTIONS for a, b in pairs):
            return True
        if kind == "gh" and gh_api and "api" in window[:3]:
            return True
        if kind in HTTP_PROGRAMS and github_api:
            return True
    return False


def scannable(command):
    """The command as the text it publishes. Its file, repo and folder values are left out, and a
    path-like word is left out unless it is a message or part of one."""
    text = command
    for pattern in (FILE_FLAG, FIELD_FILE, SUBSTITUTION, REPO_FLAG, GIT_DIR, CD_FIRST):
        text = pattern.sub(" ", text)
    kept, previous = [], ""
    for match in TOKEN.finditer(text):
        token = match.group(0)
        if token.isspace():
            kept.append(token)
            continue
        body = token[1:] if token[0] in "\"'" else token
        is_path = ANCHOR_START.match(body) and not MESSAGE_FLAG.fullmatch(previous)
        kept.append(" " if is_path else token)
        previous = token
    return "".join(kept)


def path_values(command):
    """The files a command names as the content it publishes: body, message and input files."""
    found = [match.group(1) for pattern in (FILE_FLAG, FIELD_FILE, SUBSTITUTION)
             for match in pattern.finditer(command)]
    return [value.strip("\"'") for value in found]


def read_file(bases, raw):
    """The first MAX_READ bytes of a named file, or None when none under the bases can be read."""
    paths = [os.path.join(base, raw) for base in bases]
    drive = re.fullmatch(r"/([A-Za-z])/(.*)", raw)
    if os.name == "nt" and drive:
        paths.append(f"{drive.group(1)}:/{drive.group(2)}")
    for path in paths:
        try:
            if os.path.isfile(path):
                with open(path, "rb") as handle:
                    return handle.read(MAX_READ).decode("utf-8", "replace")
        except OSError:
            continue
    return None


def named_folders(command, cwd):
    """The folders a command runs in as it names them: git -C first, then a leading cd."""
    matches = (GIT_DIR.search(command), CD_FIRST.match(command))
    return [os.path.join(cwd, match.group(1).strip("\"'")) for match in matches if match]


def origin_repo(folder, session):
    """The github.com repo that the folder's origin remote points at, or None."""
    git = program("git", session)
    result = run([git, "-C", folder, "config", "--get", "remote.origin.url"]) if git else None
    if result is None or result[0] != 0:
        return None
    return parse_repo(result[1].strip())


def shell_targets(command, segments, cwd, named):
    """The repos a shell command writes to: those it names, else its folder's origin remote."""
    targets = [parse_repo(match.group(1)) for match in REPO_FLAG.finditer(command)]
    if API_CONTEXT.search(command):
        targets += API_REPO.findall(command)
    if not targets or has_git_write(segments):
        targets.append(origin_repo(named[0] if named else cwd, cwd))
    return list(dict.fromkeys(target for target in targets if target))


def shell_plan(command, cwd):
    """(text, resolve) pairs for a shell command that writes to GitHub, or None for any other."""
    segments = [part.split() for part in SEPARATORS.split(command)]
    if not any(segment_writes(tokens) for tokens in segments):
        return None
    named = named_folders(command, cwd)
    bodies = (read_file([cwd, *named], raw) for raw in path_values(command))
    texts = [scannable(command), *(body for body in bodies if body is not None)]
    resolve = functools.lru_cache(maxsize=None)(
        lambda: shell_targets(command, segments, cwd, named))
    return [(text, resolve) for text in texts]


def fixed(repo):
    """A resolver that always gives repo, or no repo when it is None."""
    repos = [repo] if repo else []
    return lambda: repos


def mcp_plan(name, tool_input):
    """(text, resolve) pairs for an MCP tool that writes to the repo named by owner and repo."""
    owner, repo = tool_input.get("owner"), tool_input.get("repo")
    if not (isinstance(owner, str) and isinstance(repo, str)):
        return None
    if not WRITE_VERB.search(name.rsplit("__", 1)[-1]):
        return None
    target = fixed((owner, repo))
    return [(text, target) for key, value in tool_input.items()
            if key not in ("owner", "repo") for text in strings(value)]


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


def browser_plan(short, tool_input, session_id):
    """(text, resolve) pairs for the text a browser call types, each with the repo of its page."""
    page = saved_tabs(session_id).get(str(tool_input.get("tabId")))
    if short == "browser_batch":
        entries = tool_input.get("actions")
    else:
        entries = [{"name": short, "input": tool_input}]
    pairs = []
    for entry in (entries if isinstance(entries, list) else []):
        args = entry.get("input") if isinstance(entry, dict) else None
        if not isinstance(args, dict):
            continue
        if entry.get("name") == "navigate":
            url = args.get("url")
            page = (url if "://" in url else "https://" + url) if isinstance(url, str) else None
            continue
        text = entry_text(entry.get("name"), args)
        if isinstance(text, str):
            pairs.append((text, fixed(page_repo(page))))
    return pairs


def plan_for(event, cwd):
    """(text, resolve) pairs for the text a tool call publishes, or None when it publishes none."""
    name, tool_input = event.get("tool_name"), event.get("tool_input")
    if not isinstance(name, str) or not isinstance(tool_input, dict):
        return None
    if name in ("Bash", "PowerShell"):
        command = tool_input.get("command")
        return shell_plan(command, cwd) if isinstance(command, str) else None
    if name.startswith(BROWSER):
        return browser_plan(name[len(BROWSER):], tool_input, event.get("session_id"))
    if name.startswith("mcp__"):
        return mcp_plan(name, tool_input)
    return None


class SameHostRedirects(urllib.request.HTTPRedirectHandler):
    """Follows a redirect only to the API host, which is where a renamed repo's address moves."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if target.scheme != "https" or target.hostname != API_HOST:
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_answer(owner, name):
    """(HTTP status, body) of the repo's API address, or None when no answer comes back in time."""
    request = urllib.request.Request(API_URL.format(owner=owner, name=name),
                                     headers={"User-Agent": USER_AGENT})
    opener = urllib.request.build_opener(SameHostRedirects)
    try:
        with opener.open(request, timeout=API_TIMEOUT_SECONDS) as response:
            return response.status, response.read(MAX_READ)
    except urllib.error.HTTPError as error:
        return error.code, b""
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError):
        return None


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


def repo_visibility(repo):
    """'public', 'hidden' or 'private', or None when there is no answer and nothing is saved."""
    key = "/".join(repo).lower()
    path = home_path(*STATE_PARTS, "visibility.json")
    cache = read_json(path)
    entry = cache.get(key) if isinstance(cache.get(key), dict) else {}
    cached = entry.get("visibility") if entry.get("visibility") in CACHED_STATES else None
    stamp = entry.get("at")
    if cached and isinstance(stamp, (int, float)) and time.time() - stamp < ANSWER_SECONDS:
        return cached
    state = answer_state(fetch_answer(*repo))
    if state is None:
        return cached
    if state in CACHED_STATES:
        cache[key] = {"visibility": state, "at": time.time()}
        save(path, cache)
    return state


def repo_reason(word, repo):
    """Why a write that publishes word to repo is refused, or None when it may run."""
    if not all(re.fullmatch(NAME, part) for part in repo):
        return None
    state = repo_visibility(repo)
    slug = "/".join(repo)
    if state == "public":
        return (f"BLOCKED (private words): `{word}` is in this text and {slug} is a public repo. "
                "Describe it by role instead, such as `a downstream project`. "
                "The words are listed in ~/.bindwright/private-words.txt.")
    if state is None:
        return (f"BLOCKED (private words): `{word}` is in this text, and GitHub could not "
                f"be asked "
                f"whether {slug} is public. Try again once it answers. "
                "The words are listed in ~/.bindwright/private-words.txt.")
    return None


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


def refusal(words, event):
    """The reason a tool call is refused, or None when it may run."""
    cwd = event.get("cwd")
    if not isinstance(cwd, str) or not cwd:
        cwd = os.getcwd()
    for text, resolve in (plan_for(event, cwd) or []):
        found = words.search(text)
        for repo in (resolve() if found else []):
            reason = repo_reason(found.group(0), repo)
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
    reason = refusal(words, event)
    if reason:
        sys.stdout.write(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    main()
