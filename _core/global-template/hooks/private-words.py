#!/usr/bin/env python3
"""PreToolUse guard: refuse a write that would publish a private word to a public GitHub repo.

The words are listed in ~/.bindwright/private-words.txt, one per line (UTF-8, a BOM and CRLF
accepted; blank lines and # comments ignored). Matching ignores case, and a word matches only
where no letter or digit touches its ends. A missing, unreadable or empty list exits 0 at once.

A shell command is read by the helper's parser, one simple command at a time, in order. A write
to GitHub is a git commit or merge, a git tag that creates, a git notes add, append or edit, a gh
pr, issue or release change, a gh api call that changes, or a curl, wget or PowerShell web request
with a body or write method to an API address of a repo or of GraphQL. Each write is checked in one
of two ways:

- Plain: its text is every word it holds, except a commit's paths, and every file it publishes. Its
  repo is the one it names, else the one git or gh picks in its folder.
- In doubt: a word is built at run time, a body comes from another program, or the line names a file
  of the write twice. The whole command and every file it names are then checked too, for every
  repo the write could go to. A repo, address, folder or method given at run time counts as
  unknown, never as the harmless one. A number in a variable, as in gh issue comment "$N", is
  judged by the folder's repo and by what the rest of the line holds, since the variable may hold
  that: each github.com address outside the write's own text counts too, and a --repo that is no
  option of another command counts as unknown. An address whose own name holds a listed word
  counts as unknown without being asked about, unless --repo or the place after the action names
  it. A web request is judged by the API address written in it, and by an unknown one when a
  variable in it may hold another.

A command the parser cannot read is checked as its raw text against the session folder's repos. Not
read: files a commit or release adds, text another program builds or a variable an earlier call
set, a command given as text to another shell (bash -c "..."), gists, wikis, and gh commands other
than pr, issue, release and api. A GraphQL change names its target by an id, so one gh sends is
judged by the repo gh would pick, and one a web request sends goes to an unknown repo. MCP tools are
checked by their text, browser text by its tab.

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
from collections import Counter, namedtuple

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
NAME = r"[A-Za-z0-9_.-]+"
CACHED_STATES = ("public", "hidden")
BROWSER = "mcp__claude-in-chrome__"
OWNER_NAME = re.compile(r"(" + NAME + r")/(" + NAME + r")")
PAGE = re.compile(r"https?://(?:www\.)?github\.com/(" + NAME + r")/(" + NAME + r")(?:[/?#]|\Z)",
                  re.IGNORECASE)
HISTORY_MOVES = ("back", "forward")
TAB_LINE = re.compile(r'tabId (\d+): "[^\n]*" \("(https?://[^"\n]+)"\)')
WRITE_VERB = re.compile(r"(?:^|_)(?:create|update|edit|add|push|merge|submit|reply|comment|write|"
                        r"delete|close)(?:_|$)")
SESSION_ID = re.compile(r"[A-Za-z0-9-]{1,64}")
GITHUB_OWNERS = frozenset(
    "orgs users settings notifications search marketplace sponsors topics collections login "
    "features about explore apps enterprise codespaces new organizations".split())
QUICK_NAMES = ("git", "gh", "api.github.com")
QUICK_WORDS = ("commit", "merge", "tag", "notes", "pr", "issue", "release", "api")
PUSH_COMMANDS = frozenset({"pushd", "push-location"})
POP_COMMANDS = frozenset({"popd", "pop-location"})
FOLDER_COMMANDS = frozenset({"cd", "chdir", "set-location", "sl"}) | PUSH_COMMANDS | POP_COMMANDS
RUNNERS = frozenset({"sudo", "doas", "env", "command", "exec", "time", "timeout", "nohup", "nice",
                     "ionice", "stdbuf", "setsid", "xargs", "winpty"})
# What xargs adds to the command it runs.
XARGS_WORDS = [{"dynamic": "$@", "shape": "\0", "canBeMany": True}]
RUNNER_MOVES = ("-C", "-D", "--chdir")
CMDLETS = frozenset({"invoke-restmethod", "irm", "invoke-webrequest", "iwr"})
PROGRAMS = frozenset({"git", "gh", "curl", "wget"}) | CMDLETS | FOLDER_COMMANDS
GIT_GLOBAL_VALUES = frozenset({"-C", "-c", "--git-dir", "--work-tree", "--namespace",
                               "--exec-path", "--config-env"})
GIT_TAG_READS = frozenset({"-l", "--list", "-d", "--delete", "-v", "--verify", "-n", "--contains",
                           "--no-contains", "--merged", "--no-merged", "--points-at"})
GIT_NOTES_WRITES = frozenset({"add", "append", "edit"})
GH_ACTIONS = {
    "pr": frozenset("create new edit comment review merge close reopen ready".split()),
    "issue": frozenset("create new edit comment close reopen".split()),
    "release": frozenset("create new edit".split()),
}
# The gh options whose value is text or a file, never the pull request or issue a command is about.
GH_TEXTS = frozenset("-b --body -t --title -F --body-file -n --notes --notes-file --subject".split())
API_VALUES = frozenset("-X --method -f --raw-field -F --field -H --header -q --jq -t --template -p "
                       "--preview --input --cache --hostname".split())
# The options of a gh api call that only reads.
API_READS = (API_VALUES - {"-X", "--method", "-f", "--raw-field", "-F", "--field", "--input"}) | {
    "-i", "--include", "--paginate", "--silent", "--slurp", "--verbose"}
# The one-letter git and gh options that take no value, so another may be joined to them.
SWITCHES = "adefinpqrsvwz"
MAX_PATH = 260
REPO_PAGE = re.compile(r"https?://(?:www\.)?github\.com/\S+")
# A place in a line that names a repo, and the repo when it is plain text.
PLAIN_REPO = r"(" + NAME + "/" + NAME + r"(?![\w.$\x60\0-]))?"
REPO_LINK = re.compile(r"(?<![\w.-])(?:www\.)?github\.com/" + PLAIN_REPO)
# A gh option that names a repo, and not a word such as PowerShell's -Raw or -Recurse.
REPO_OPTION = re.compile(r"(?<![\w-])(?:--repo\b|-[" + SWITCHES + r"]*R(?![A-Za-z]+(?![\w./-])))")
# The programs whose own -R has nothing to do with a repo's name.
R_PROGRAMS = frozenset("chgrp chmod chown cp diff grep less ls rm rsync".split())
# A PowerShell value that is one string, where the parser says it may be several words.
ONE_STRING = re.compile(r'"(?:[^"\x60]|\x60.|"")*"|@(["\'])\r?\n.*\n\1@', re.DOTALL)
VARIABLE = re.compile(r"\$\{?(?:\w+:)?(\w+)")
API_START = r"(?:https?://)?(?:[^/@]*@)?api\.github\.com\.?(?::\d*)?(?![^/])"
API_MENTION = re.compile(r"api\.github\.com", re.IGNORECASE)
ENDPOINT = re.compile("(?:" + API_START + ")?/?(?:repos/|repositories/|graphql\\b)")
# A word that opens with a part built at run time, so all of it may be an address.
BUILT_ADDRESS = re.compile(r"(?:--url=|-Uri:)?(?:https?://)?(?:[\w.:@%][\w.:@%-]*)?\0", re.IGNORECASE)
WEB_ADDRESS = re.compile(r"(?:--url=|-Uri:)?(" + API_START + ".*)", re.IGNORECASE)
ADDRESS_START = re.compile(r"^.*?\brepos/[^/]+/[^/?#\"']+")
GITHUB_HOST = re.compile(r"(?:.*[^a-z0-9])?github\.com(?![a-z0-9]).*")
HTTP_SENDS = re.compile(r"-[A-Za-z]*[dFTXK]|--(?:config|data|json|form|upload-file|post|body|request|method)|"
                        r"-(?i:me|b|inf|form)")
HTTP_METHOD = re.compile(r"-[A-Za-z]*X|--request|--method")
CMDLET_SENDS = re.compile(r"-(?i:me|b|inf|form|cu)")
HTTP_READS = re.compile(r"(?i:-[a-z]*X|--request|--method|-Method)[ =:]?(?i:GET|HEAD)(?: |\Z)")
FILE_NAME = re.compile(r"[^\s\"'|&<>()]*\.\w+")
HEREDOC = re.compile(r"<<-?\s*[\"']?(\w+)[\"']?[^\n]*\n.*?\n?\s*\1\b", re.DOTALL)
QUOTED_HEREDOC = re.compile(r"\$\(\s*cat <<-?\s*([\"'])(\w+)\1\n.*?\n?\s*\2\s*\)", re.DOTALL)
FOLDER_WORD = re.compile(r"(?<![\w.-])(?:" + "|".join(sorted(FOLDER_COMMANDS)) + r")(?![\w.-])",
                         re.IGNORECASE)
TOKEN_ENDS = re.compile(r"[\s\"'()<>|;&=@,{}\x60]+")
ESCAPED_BREAK = re.compile(r"[\\\x60][nrt]")
# env: the plain values each variable is given. values: the same values as words, built ones too.
Line = namedtuple("Line", "raw shell commands env values")
# text: what the write publishes. resolve: gives its repos. blank: the words that name its files and
# repo. names: the files among its words. doubt: its text may hold more than its words show.
Write = namedtuple("Write", "text resolve blank names doubt")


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
    lines = (line.strip() for line in text.splitlines())
    entries = [r"\s+".join(map(re.escape, line.split())) for line in lines
               if line and not line.startswith("#")]
    if not entries:
        return None
    edge, alternatives = r"[^\W_]", "|".join(entries)
    return re.compile(rf"(?<!{edge})(?:{alternatives})(?!{edge})", re.IGNORECASE)


def json_object(data):
    """The object a JSON text or its bytes hold, or None when they hold no object."""
    try:
        value = json.loads(data)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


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
        with open(path, "rb") as handle:
            return json_object(handle.read()) or {}
    except OSError:
        return {}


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
    return shutil.which(name, path=os.pathsep.join(folders)) if folders else None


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
                                     headers={"User-Agent": "bindwright-private-words"})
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
    if state in CACHED_STATES:
        cache[key] = {"visibility": state, "at": time.time()}
        save(path, cache)
    return state or cached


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


def tabs_path(session_id):
    """The file of the page addresses a session's tabs listed; None for an id of another shape."""
    known = isinstance(session_id, str) and SESSION_ID.fullmatch(session_id)
    return home_path(*STATE_PARTS, f"tabs-{session_id}.json") if known else None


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
    data = json_object(body) if status == 200 else None
    if data is None or not isinstance(data.get("private"), bool):
        return None
    return "private" if data["private"] else "public"


def remember_tabs(event):
    """Saves the page address of each tab a tab listing shows, for this session's later calls."""
    name, path = event.get("tool_name"), tabs_path(event.get("session_id"))
    if path is None or not (isinstance(name, str) and name.startswith(BROWSER)):
        return
    text = "\n".join(strings(event.get("tool_response")))
    found = {match.group(1): match.group(2) for match in TAB_LINE.finditer(text)}
    if not found:
        return
    save(path, {**read_json(path), **found})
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
    data = json_object(result[1]) if result and result[0] == 0 else None
    if data is None or not isinstance(data.get("assignments"), list):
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
                 command.encode("utf-8", "replace"))
    data = parse_result(result)
    if data is None or data.get("error"):
        return None, [], BROKEN if data is None else UNREAD
    return data["commands"], data["assignments"], None


def line_values(assignments):
    """Every value the line gives each variable, as words, by name."""
    values = {}
    for item in assignments:
        if isinstance(item, dict) and isinstance(item.get("name"), str) and isinstance(
                item.get("value"), (str, dict)):
            values.setdefault(item["name"].split(":")[-1].lstrip("$").upper(), []).append(item["value"])
    return values


def line_env(assignments):
    """Every value the line gives each variable, by name; None for a value built at run time."""
    env = {}
    for item in assignments:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            value = item.get("value")
            text = source(value).strip("\"'") if isinstance(value, (str, dict)) else ""
            built = isinstance(value, dict) and re.search(r"[$(@\x60]", text)
            env.setdefault(item["name"].split(":")[-1].upper(), []).append(None if built else text)
    return env


def source(word):
    """The text a word puts on a command: its value, or the source of a word built at run time."""
    return word if isinstance(word, str) else str(word.get("dynamic", ""))


def is_built(word):
    """Whether a word's text is only known at run time: not a quoted heredoc, $'...' or @'...'@."""
    if isinstance(word, str):
        return False
    text = QUOTED_HEREDOC.sub("", source(word))
    if text.startswith("@'"):
        return False
    text = text[2:] if text.startswith("$'") else text
    return "$" in text or "\x60" in text or text[:1] in ("(", "@")


def shape(word):
    """A word as the program sees it, without its quotes and with a NUL for each part built at run
    time. Every option, setting, name and address is read from it."""
    return word if isinstance(word, str) else str(word.get("shape", "\0"))


def is_option(word):
    text = shape(word)
    return len(text) > 1 and text.startswith("-")


def part_of(text):
    """A part of a word's shape as a word: plain text unless something in it is built at run time."""
    return {"dynamic": text, "shape": text} if "\0" in text else text


def is_many(word):
    """Whether a word may turn into several, options among them, such as $ARGS."""
    return isinstance(word, dict) and bool(word.get("canBeMany"))


def may_split(word, line):
    """Whether a word may put options of its own on a command. A PowerShell variable stays one word
    when each value the line gives it is one string, as a list is not."""
    if not is_many(word) or line.shell != "powershell":
        return is_many(word)
    name = VARIABLE.fullmatch(source(word))
    values = line.values.get(name.group(1).upper(), []) if name else []
    return not values or not all(is_one_string(value, line) for value in values)


def may_be_anything(args, values, line, known=None):
    """Whether a word built at run time may hold an option or a target: any that may split, and any
    that is no value of the given options. The word at known is left out."""
    return any(index != known and (may_split(word, line) or (
        is_built(word) and not is_option(word) and shape(args[index - 1]) not in values))
               for index, word in enumerate(args))


def elsewhere(pattern, line, words):
    """What a pattern finds in a line beyond the given words, so a variable may hold it. A command
    inside one of the words is not read as part of that word."""
    is_plain = [not is_built(word) or line.shell == "powershell" and "$(" not in source(word)
                and is_one_string(word, line) for word in words]
    own = [source(word) if plain else shape(word) for word, plain in zip(words, is_plain)]
    found = Counter(pattern.findall(line.raw))
    return list((found - Counter(hit for text in own for hit in pattern.findall(text))).elements())


def is_one_string(word, line):
    """Whether a value is one string, which the parser cannot tell for one in PowerShell's double
    quotes."""
    return not is_many(word) or line.shell == "powershell" and bool(ONE_STRING.fullmatch(source(word)))


def command_name(words):
    """The lower-case program a command runs, without a Windows extension ('' if built)."""
    if not words or not isinstance(words[0], str):
        return ""
    root, extension = os.path.splitext(os.path.basename(words[0].replace("\\", "/")).lower())
    return root if extension in (".exe", ".cmd", ".bat", ".com") else root + extension


def unwrap(words):
    """(the words from the program a runner such as timeout or sudo starts, the variables set
    before it). A command no runner starts is given back as it is."""
    if command_name(words) not in RUNNERS:
        return words, {}
    at = next((index for index in range(1, len(words))
               if command_name(words[index:index + 1]) in PROGRAMS), len(words))
    # In sudo -u git git commit, the first git is a user.
    while command_name(words[at + 1:at + 2]) in PROGRAMS:
        at += 1
    own = {}
    for word in words[1:at]:
        name, equals, value = shape(word).partition("=")
        if equals and not is_option(word):
            own[name.upper()] = [None if is_built(word) else value]
    return words[at:], own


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


class Folders:
    """The folder each command of a line runs in. A line that changes folder inside a subshell
    leaves it unknown which change still holds, so there every folder reached so far counts."""

    def __init__(self, session, line):
        self.current = session
        self.pushed = []
        self.reached = [session]
        changes = any(command_name(words) in FOLDER_COMMANDS for words in line.commands)
        self.is_doubtful = changes and may_be_in_subshell(line.raw)

    def follow(self, name, args):
        """Moves to the folder a folder command gives."""
        if name in POP_COMMANDS:
            self.current = self.pushed.pop() if self.pushed else None
        else:
            if name in PUSH_COMMANDS:
                self.pushed.append(self.current)
            self.current = change_folder(self.current, args)
        self.reached.append(self.current)

    def now(self):
        """The folders a command here may run in; None among them is one that cannot be known."""
        return tuple(dict.fromkeys(self.reached)) if self.is_doubtful else (self.current,)


def may_be_in_subshell(raw):
    """Whether a parenthesis or a backtick stands anywhere before a folder command."""
    last = max((match.start() for match in FOLDER_WORD.finditer(raw)), default=0)
    return bool(re.search(r"[(\x60]", raw[:last]))


def flag_values(args, short, longs):
    """(value, index of the word holding it) of each use of a flag: apart, attached, after =, or at
    the end of joined short options. The value is None when no word follows."""
    found = []
    for index, word in enumerate(args):
        if not is_option(word):
            continue
        text = shape(word)
        name, equals, value = text.partition("=")
        attached = re.match(f"-[{SWITCHES}]*{short}=?(.+)", text, re.DOTALL) if short else None
        if name in longs and equals:
            found.append((part_of(value), index))
        elif text in longs or (short and re.fullmatch("-[A-Za-z]*" + short, text)):
            found.append((args[index + 1] if index + 1 < len(args) else None, index + 1))
        elif attached:
            found.append((part_of(attached.group(1)), index))
    return found


def read_file(folders, path):
    """The start of a file, from the first of the folders that holds it; None when unreadable."""
    for folder in folders if isinstance(path, str) and path != "-" else ():
        place = os.path.join(folder or "", expand_path(path))
        try:
            if os.path.isfile(place):
                with open(place, "rb") as handle:
                    return handle.read(MAX_READ).decode("utf-8", "replace")
        except OSError:
            continue
    return None


def contents(names, folders):
    """The text of every name that is a file in one of the folders."""
    short = [name for name in dict.fromkeys(names) if 0 < len(name) <= MAX_PATH]
    return [text for text in (read_file(folders, name) for name in short) if text is not None]


def build_write(args, skipped, files, sources, folders, resolve):
    """The Write of a command. Its text is every word not skipped, the files its flags give, read in
    the sources, and any file another word names in the folders. It is in doubt when a word is built
    at run time, a given file cannot be read, or the line names one of its files twice, as when it
    writes one."""
    given = [(path, read_file(sources, path)) for path, _ in files]
    skipped = skipped | {index for _, index in files}
    words = [source(word) for index, word in enumerate(args) if index not in skipped]
    # A value joined to one-letter options, as in -am"text", starts after up to four letters.
    words += [word[cut:] for word in words if re.match("-[A-Za-z]", word) for cut in range(2, 6)]
    pieces = [piece for word in words for piece in {word, *re.split("[=@<;]", word)}]
    names = [path for path, _ in given if isinstance(path, str)] + [
        piece for piece in pieces if FILE_NAME.fullmatch(piece)]
    texts = words + [text for _, text in given if text is not None] + contents(pieces, folders)
    blank = [args[index] for index in skipped if index < len(args) and isinstance(args[index], str)]
    return Write("\n".join(texts), resolve, blank, names,
                 any(map(is_built, args)) or "-" in pieces or None in [text for _, text in given])


def git_write(args, folders, line):
    """The Write of a git commit or merge, or of a git tag or notes that creates; else None."""
    at = 0
    while at < len(args) and is_option(args[at]):
        option = shape(args[at])
        if option == "-C":
            folders = tuple(change_folder(folder, args[at + 1:at + 2]) for folder in folders)
        if option.startswith(("--git-dir", "--work-tree")):
            folders = (None,)
        at += 2 if option in GIT_GLOBAL_VALUES else 1
    subcommand, rest = (args[at] if at < len(args) else ""), args[at + 1:]
    # A word built at run time here may hold options too, -C among them.
    if "GIT_DIR" in line.env or not isinstance(subcommand, str):
        folders = (None,)
    if subcommand != "commit" and not git_creates(subcommand, rest):
        return None
    skipped = set()
    if subcommand == "commit":
        end = rest.index("--") if "--" in rest else len(rest)
        skipped = {index for index, word in enumerate(rest) if isinstance(word, str) and (
            index > end or not any(map(is_option, rest[max(0, index - 1):index + 1])))}
    # No folder: a file name in a message is only text, since git reads just the file after -F.
    return build_write(rest, skipped, flag_values(rest, "F", ("--file",)), folders, (),
                       folder_repos(folders))


def git_creates(subcommand, rest):
    """Whether a git command other than commit makes a merge commit, a tag or a note; a built
    subcommand counts."""
    if not isinstance(subcommand, str):
        return True
    plain = {word for word in rest if isinstance(word, str)}
    if subcommand == "tag":
        return bool(rest) and not plain & GIT_TAG_READS and not any(
            re.fullmatch(r"-n\d+", word) for word in plain)
    return subcommand == "merge" or subcommand == "notes" and bool(plain & GIT_NOTES_WRITES)


def folder_repos(folders, for_gh=False):
    """The resolver of the repos a write from any of the folders may go to."""
    return union(*[lambda look, folder=folder: look.repos(folder, for_gh) for folder in folders])


def union(*resolvers):
    """The resolver of every repo the given ones give."""
    return lambda look: list(dict.fromkeys(repo for resolve in resolvers for repo in resolve(look)))


def unknown_repo(_look):
    return [None]


def fixed(repo):
    """A resolver that always gives repo, or no repo when it is None."""
    return lambda look: [repo] if repo else []


def named_repo(value):
    """The resolver of the repo a value names, nothing for a host other than github.com."""
    parsed = repo_from(value.lstrip("=")) if isinstance(value, str) else None
    if parsed is None or not all(re.fullmatch(NAME, part) for part in parsed[1:]):
        return unknown_repo
    host, owner, name = parsed
    return fixed((owner, name) if host == "github.com" else None)


def gh_folder(folders, line):
    """The resolver of the repo gh picks by itself: GH_REPO, else the folder's. A line with several
    gh commands may set GH_REPO for one of them only, so there both count."""
    values = line.env.get("GH_REPO", [])
    if not values:
        return folder_repos(folders, for_gh=True)
    named = [named_repo(value) for value in values]
    calls = sum(command_name(unwrap(words)[0]) == "gh" for words in line.commands)
    return union(*named, *([folder_repos(folders, for_gh=True)] if calls > 1 else []))


def gh_target(args, folders, line):
    """(resolver, indexes of the words that name the repo): the page address after the action, else
    every --repo value, else the repo gh picks, each with any page address the command names and any
    repo a word built at run time may hold."""
    texts = GH_TEXTS if args[1:2] == ["review"] else GH_TEXTS | {"-c", "--comment"}
    pages = [index for index, word in enumerate(args) if REPO_PAGE.fullmatch(shape(word))
             and shape(args[index - 1]) not in texts]
    if 2 in pages:
        return named_repo(shape(args[2])), {2}
    if not isinstance(args[0], str):
        return unknown_repo, set()
    flagged = flag_values(args, "R", ("--repo",))
    picked = [named_repo(value) for value, _ in flagged] or [gh_folder(folders, line)]
    picked += [possible_repo(shape(args[index])) for index in pages]
    if may_be_anything(args, texts, line):
        picked += held_repos(args, texts, line)
    return union(*picked), {index for _, index in flagged}


def held_repos(args, texts, line):
    """The resolvers of the repos a variable of a gh command may hold: each page address outside the
    command's own words and the variables its text options use, and an unknown one for a --repo that
    is no option of the line's commands."""
    used = {True: set(), False: set()}
    for before, word in zip(args, args[1:]):
        is_text = shape(before) in texts and not may_split(word, line)
        used[is_text].update(map(str.upper, VARIABLE.findall(source(word)) if is_built(word) else []))
    held = [value for name in used[True] - used[False] for value in line.values.get(name, [])]
    options = [word for whole in line.commands for word in repo_option_words(unwrap(whole)[0])]
    return [possible_repo(link) for link in elsewhere(REPO_LINK, line, args + held)] + (
        [unknown_repo] if elsewhere(REPO_OPTION, line, options + held) else [])


def repo_option_words(words):
    """The words of a command whose -R or --repo is its own: all of git's and gh's, and the options
    of a program that has its own -R."""
    name = command_name(words)
    return words if name in ("git", "gh") else list(filter(is_option, words)) if name in R_PROGRAMS else []


def possible_repo(name):
    """The resolver of a repo a write may go to by a name in its line. One that holds a listed word
    counts as unknown, since asking GitHub about it would send the word."""
    named = named_repo(name)
    return lambda look: [None if repo and look.words.search("/".join(repo)) else repo
                         for repo in named(look)]


def gh_changes(args):
    """Whether a gh command changes a pull request, issue or release. Two plain words in front
    settle it; behind an option, any later action counts."""
    group, action = (args + ["", ""])[:2]
    if isinstance(group, str) and not is_option(group):
        if group not in GH_ACTIONS:
            return False
        if isinstance(action, str) and not is_option(action):
            return action in GH_ACTIONS[group]
    words = {word for word in args if isinstance(word, str)}
    return any(not isinstance(word, str) for word in args[:2]) or any(
        name in words and actions & words for name, actions in GH_ACTIONS.items())


def gh_write(args, folders, line):
    """The Write of a gh pr, issue or release change, or of a gh api call; else None."""
    if args[:1] == ["api"]:
        return api_write(args, folders, line)
    if not gh_changes(args):
        return None
    resolve, named = gh_target(args, folders, line)
    # No folder: the files a release adds are left out, as those of a commit are.
    return build_write(args, named, flag_values(args, "F", ("--body-file", "--notes-file")), folders,
                       (), resolve)


def address_path(address):
    """The parts of an API address after the host, without what a ? or # adds. Another host, or one
    built at run time, stays as the first part."""
    text = re.sub("^(?:" + API_START + "|https?://)", "", address, flags=re.IGNORECASE)
    return re.split("[?#]", text)[0].strip("/").split("/")


def address_target(address, own):
    """The resolver of the repo an API address names, own for a GraphQL call; None for an address
    that is not covered. One whose repo is built at run time or given by id is unknown."""
    parts = address_path(address)
    if parts == ["graphql"]:
        return own
    if parts[0] == "repos" and (len(parts) > 2 or "\0" in parts[-1]):
        return named_repo("/".join(parts[1:3]))
    return unknown_repo if "\0" in parts[0] or parts[0] == "repositories" else None


def without_repo(word):
    """An API address without its owner and repo, which are no published text. The rest can be, as
    the path of a file it creates."""
    text = ADDRESS_START.sub("", source(word))
    return text if isinstance(word, str) else {**word, "dynamic": text}


def only_reads(queries, text):
    """Whether a GraphQL call is seen to read: each of its queries is plain and opens as one."""
    return bool(queries) and "mutation" not in text.lower() and all(
        query is not None and re.match(r"\s*(?:query\b|\{)", query) for query in queries)


def gh_queries(args, folders, line):
    """The query of each query field of a gh api call. None for one that cannot be seen: a file that
    is missing, in a folder nobody knows, or named twice, as when the line writes it."""
    fields = [shape(value)[len("query="):] for value, _ in flag_values(
        args, "[fF]", ("--field", "--raw-field")) if value and shape(value).startswith("query=")]
    return [field if field[:1] != "@" else None if None in folders or is_named_twice(field[1:], line)
            else read_file(folders, field[1:]) for field in fields]


def api_address(args):
    """The index of a gh api call's address, None without one: the first word that is neither an
    option nor its value, else, or when that may be several words, any that opens as an address."""
    at = 1
    while at < len(args) and is_option(args[at]):
        # In -iX POST, the joined i takes no value.
        at += 2 if re.sub("^-i(?=.)", "-", shape(args[at])) in API_VALUES else 1
    if at < len(args) and not is_many(args[at]) and address_target(shape(args[at]), unknown_repo):
        return at
    opens = (index for index, word in enumerate(args) if index and ENDPOINT.match(shape(word)))
    return next(opens, at if at < len(args) else None)


def api_write(args, folders, line):
    """The Write of a gh api call that changes a repo; an address not covered is left alone."""
    at = api_address(args)
    path = address_path(shape(args[at])) if at else []
    is_filled = path[:1] == ["repos"] and path[1:3] in (["{owner}", "{repo}"], [":owner", ":repo"])
    own = gh_folder(folders, line)
    resolve = own if is_filled else address_target(shape(args[at]), own) if at else None
    if resolve is None:
        return None
    write = build_write([*args[:at], without_repo(args[at]), *args[at + 1:]], set(),
                        flag_values(args, None, ("--input",)), folders, folders, resolve)
    if path == ["graphql"]:
        reads = only_reads(gh_queries(args, folders, line), write.text)
    else:
        reads = api_reads(args)
    # A variable alone in the address's place may hold options too.
    known = None if is_many(args[at]) and shape(args[at]).startswith("\0") else at
    return None if reads and not may_be_anything(args, API_VALUES, line, known) else write


def api_reads(args):
    """Whether a gh api call is seen to read: each option is one a read uses, written on its own, or
    a plain GET sends the fields as part of the address."""
    methods = [value for value, _ in flag_values(args, "X", ("--method",))]
    if methods:
        return all(isinstance(method, str) and method.upper() == "GET" for method in methods)
    return all(shape(word).partition("=")[0] in API_READS for word in args if is_option(word))


def http_changes(words, shell):
    """Whether a web request sends a body or uses a method other than GET, or takes options from a
    variable, which may hold either. In PowerShell a plain curl or wget may be a cmdlet's alias, so
    there an option of either kind counts."""
    texts = list(map(shape, words))
    name, is_powershell = command_name(words), shell == "powershell"
    if name not in CMDLETS and any(
            is_many(word) and not WEB_ADDRESS.match(shape(word)) for word in words):
        return True
    is_get = any(re.fullmatch("--get|-[A-Za-z]*G", text) for text in texts)
    patterns = [] if name in CMDLETS else [HTTP_METHOD if is_get else HTTP_SENDS]
    if is_powershell and not texts[0].lower().endswith(".exe"):
        patterns.append(CMDLET_SENDS)
    return any((is_powershell and source(word).startswith("@")) or (
        any(pattern.match(text) for pattern in patterns)
        and not HTTP_READS.match(text + " " + following))
               for word, text, following in zip(words, texts, texts[1:] + [""]))


def may_be_address(word):
    """Whether a word may turn out to be a web address, or to hold one among several words."""
    return is_many(word) or is_built(word) and bool(BUILT_ADDRESS.match(shape(word)))


def http_write(words, folders, line):
    """The Write of a web request that changes a repo through the GitHub API; else None. It goes to
    each API address written in it, and to an unknown one when a variable may hold another."""
    if API_HOST not in line.raw.lower() or not http_changes(words, line.shell):
        return None
    matches = {index: WEB_ADDRESS.match(shape(word)) for index, word in enumerate(words)}
    addresses = {index: match.group(1) for index, match in matches.items() if match}
    found = [address_target(address, unknown_repo) for address in addresses.values()]
    targets = [target for target in found if target]
    others = [word for index, word in enumerate(words) if index not in addresses]
    if any(map(may_be_address, others)) and (not targets or elsewhere(
            API_MENTION, line, [word for whole in line.commands
                                if command_name(unwrap(whole)[0]) in PROGRAMS for word in whole])):
        targets.append(unknown_repo)
    write = build_write([without_repo(word) if index in addresses else word
                         for index, word in enumerate(words)], set(), [], (), folders, union(*targets))
    is_graphql = ["graphql"] in map(address_path, addresses.values())
    queries = re.findall(r'query\\*"\s*:\s*\\*"([^"]*)', write.text)
    return write if targets and not (is_graphql and only_reads(queries, write.text)) else None


def line_text(write, line, folders, cleared):
    """All a line could publish: the command without the paths it only visits, and every file it
    names. A bare name stays in, since the text may hold it."""
    raw = line.raw
    for word in write.blank + cleared:
        if "/" in word or "\\" in word:
            raw = raw.replace(word, " ", 1)
    names = TOKEN_ENDS.split(HEREDOC.sub("", line.raw))
    names += [word for words in line.commands for word in words if isinstance(word, str)]
    return "\n".join([raw, *contents(names, folders)])


def is_named_twice(name, line):
    """Whether a line names a file more than once, as when it writes the file first."""
    short = os.path.basename(name.replace("\\", "/"))
    return bool(short) and line.raw.count(short) > 1


def is_doubtful(write, line):
    """Whether a write may publish text its own words do not show."""
    escapes = line.shell == "powershell" and re.search(r"\x60[nrt]", line.raw)
    return write.doubt or bool(escapes) or any(is_named_twice(name, line) for name in write.names)


def shell_plan(command, shell, look):
    """The (text, resolve, note) checks of a shell command that may write to GitHub."""
    commands, assignments, note = parse_shell(command, shell, look)
    if note is not None:
        return [(command, folder_repos((look.session,), for_gh=True), NOT_READ.format(note))]
    line = Line(command, shell, commands, line_env(assignments), line_values(assignments))
    folders, pairs, cleared = Folders(look.session, line), [], []
    for whole in commands:
        whole = whole + XARGS_WORDS if command_name(whole) == "xargs" else whole
        words, own = unwrap(whole)
        name, args = command_name(words), words[1:]
        if name in FOLDER_COMMANDS:
            cleared.extend(word for word in args if isinstance(word, str))
            folders.follow(name, args)
            continue
        moves = any(shape(word).startswith(RUNNER_MOVES) for word in whole[:len(whole) - len(words)])
        here = (None,) if moves else folders.now()
        with_own = line._replace(env={**line.env, **own})
        write = (git_write(args, here, with_own) if name == "git"
                 else gh_write(args, here, with_own) if name == "gh"
                 else http_write(words, here, with_own) if name in PROGRAMS else None)
        if write is None:
            continue
        pairs.append((write.text, write.resolve, UNSURE_FOLDER if len(here) > 1 else ""))
        if is_doubtful(write, line):
            pairs.append((line_text(write, line, here, cleared), write.resolve, IN_DOUBT))
    return pairs


NO_NODE = "Node 18 or later is not on PATH: install Node, then run /bindwright:update"
NO_PARSER = "Bindwright's helper is missing: run /bindwright:update to install it"
BROKEN = "the parser gave no reading"
UNREAD = "the parser found syntax it cannot read"
NOT_READ = (" The command could not be read ({}), so its text was checked as it is: write it as plain"
            " commands.")
UNSURE_FOLDER = " It may run in more than one folder here: name the folder with git -C or a plain cd."
IN_DOUBT = (" Part of this write's text is only known when it runs, so the whole command and its files"
            " were checked: run the write alone, with its text in it or in a file that already exists.")


def repo_from(text):
    """(host, owner, name) of a repo named as owner/name, a host path or a URL, or None. A host
    without a dot, or with github.com in its name, is an SSH alias or another name of GitHub's."""
    value = text.strip("\"'")
    if OWNER_NAME.fullmatch(value):
        return ("github.com", *value.split("/"))
    if "://" in value:
        value = value.split("://", 1)[1]
    elif ":" in value.split("/")[0][2:]:
        value = value.replace(":", "/", 1)
    host, _, path = value.partition("/")
    host = host.rsplit("@", 1)[-1].split(":")[0].lower()
    parts = path.lstrip("/").split("/")
    if len(host) < 2 or len(parts) < 2:
        return None
    if "." not in host or GITHUB_HOST.fullmatch(host):
        host = "github.com"
    return host, parts[0], parts[1][:-4] if parts[1].endswith(".git") else parts[1]


def github_repos(urls):
    """The github.com repos among remote addresses."""
    repos = [repo_from(url) for url in urls]
    return list(dict.fromkeys((repo[1], repo[2]) for repo in repos
                              if repo is not None and repo[0] == "github.com"))


def remote_repos(folder, for_gh, git_output):
    """The repos a write from a folder may go to; [None] when unknown. git goes to origin, else to
    any remote. gh goes to the remote it saved as its default, else to any remote."""
    if folder is None or not os.path.isdir(folder):
        return [None]
    listed = git_output(folder, "remote", "-v")
    if listed is None:
        return [None]
    remotes = [parts[:2] for parts in map(str.split, listed.splitlines()) if len(parts) >= 2]
    everything = github_repos([url for _, url in remotes])
    if not for_gh:
        origin = [url for name, url in remotes if name == "origin"]
        return github_repos(origin) if origin else everything
    if len(everything) < 2:
        return everything
    saved = (git_output(folder, "config", "--get-regexp", r"^remote\..*\.gh-resolved$") or "").split()
    if len(saved) != 2:
        return everything
    chosen = saved[0][len("remote."):-len(".gh-resolved")]
    urls = [url for name, url in remotes if name == chosen] if saved[1] == "base" else [saved[1]]
    return github_repos(urls) or everything


class Lookups:
    """The folder and repo lookups of one hook run; each one is asked at most once."""

    def __init__(self, session, deadline, words):
        self.session = session
        self.deadline = deadline
        self.words = words
        self.origins = {}
        self.states = {}

    def git_output(self, folder, *args):
        """What a git command prints in a folder, '' when it fails, None when it cannot run."""
        git = program("git", self.session)
        timeout = seconds_left(self.deadline, LOOKUP_SECONDS)
        result = run([git, "-C", folder, *args], timeout) if git else None
        return None if result is None else result[1] if result[0] == 0 else ""

    def repos(self, folder, for_gh):
        """The repos a write from a folder may go to, as remote_repos gives them."""
        key = (folder, for_gh)
        if key not in self.origins:
            self.origins[key] = remote_repos(folder, for_gh, self.git_output)
        return self.origins[key]

    def state(self, repo):
        """The visibility of a repo, as repo_visibility gives it."""
        if repo not in self.states:
            timeout = seconds_left(self.deadline, API_TIMEOUT_SECONDS)
            self.states[repo] = repo_visibility(repo, timeout)
        return self.states[repo]


def repo_reason(word, repo, note, look):
    """Why a write that publishes word to repo is refused, or None when it may run."""
    opening = "BLOCKED (private words): `" + word + "` is in this text"
    listed = " The words are listed in ~/.bindwright/private-words.txt."
    if repo is None:
        return (opening + ", and it is not clear which repo it goes to: write the repo in the command,"
                " with --repo or in the address, or run the write from its folder." + listed + note)
    if not all(re.fullmatch(NAME, part) for part in repo):
        return None
    state, slug = look.state(repo), "/".join(repo)
    if state == "public":
        return (opening + " and " + slug + " is a public repo. Describe it by role instead, such as"
                " `a downstream project`." + listed + note)
    if state is None:
        return (opening + ", and GitHub could not be asked whether " + slug + " is public. Try again"
                " once it answers." + listed + note)
    return None


def browser_plan(short, tool_input, session_id):
    """The (text, resolve, note) checks for typed browser text, each with its tab's page repo."""
    path = tabs_path(session_id)
    pages = read_json(path) if path else {}
    entries = tool_input.get("actions") if short == "browser_batch" else [
        {"name": short, "input": tool_input}]
    pairs = []
    for entry in entries if isinstance(entries, list) else []:
        args = entry.get("input") if isinstance(entry, dict) else None
        if not isinstance(args, dict):
            continue
        tab, name = str(args.get("tabId")), entry.get("name")
        if name == "navigate":
            url = args.get("url") if isinstance(args.get("url"), str) else ""
            pages[tab] = url if "://" in url or url in HISTORY_MOVES else "https://" + url
            continue
        text = entry_text(name, args)
        if isinstance(text, str):
            page = pages.get(tab)
            resolve = unknown_repo if page in HISTORY_MOVES else fixed(page_repo(page))
            pairs.append((text, resolve, ""))
    return pairs


def mcp_plan(name, tool_input):
    """The (text, resolve, note) checks for an MCP tool that writes to owner's repo."""
    owner, repo = tool_input.get("owner"), tool_input.get("repo")
    is_write = WRITE_VERB.search(name.rsplit("__", 1)[-1])
    if not (is_write and isinstance(owner, str) and isinstance(repo, str)):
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
        # An escaped line break or tab ends in a letter, which would hide a word right after it.
        found = words.search(text) or words.search(ESCAPED_BREAK.sub(" ", text))
        for repo in (resolve(look) if found else []):
            reason = repo_reason(found.group(0), repo, note, look)
            if reason:
                return reason
    return None


def main():
    words = load_words()
    event = json_object(sys.stdin.buffer.read()) if words else None
    if event is None:
        return
    if event.get("hook_event_name") == "PostToolUse":
        remember_tabs(event)
        return
    cwd = event.get("cwd")
    reason = refusal(words, event, Lookups(cwd if isinstance(cwd, str) and cwd else os.getcwd(),
                                           time.monotonic() + HOOK_SECONDS, words))
    if reason:
        sys.stdout.write(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    main()
