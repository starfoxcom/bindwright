"""The repos a write may go to, and whether GitHub shows each one to a visitor."""

import http.client
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

STATE_PARTS = (".bindwright", "private-words")
MAX_READ = 1_000_000
# Stands in for the repo of a gh write whose options cannot be read.
UNREAD_OPTIONS = "unread options"
ANSWER_SECONDS = 3600
LOOKUP_SECONDS = 4
API_TIMEOUT_SECONDS = 5
API_HOST = "api.github.com"
API_URL = "https://" + API_HOST + "/repos/{owner}/{name}"
NAME = r"[A-Za-z0-9_.-]+"
CACHED_STATES = ("public", "hidden")
OWNER_NAME = re.compile(r"(" + NAME + r")/(" + NAME + r")")
GITHUB_HOST = re.compile(r"(?:.*[^a-z0-9])?github\.com(?![a-z0-9]).*")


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


def json_object(data):
    """The object a JSON text or its bytes hold, or None when they hold no object."""
    try:
        value = json.loads(data)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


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


def seconds_left(deadline, limit):
    """The timeout of a step that may take up to limit seconds, cut short by the deadline."""
    return max(0.1, min(limit, deadline - time.monotonic()))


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
    """'public', 'hidden' or 'private', or None when GitHub gives no answer. A saved answer counts for an
    hour, and after that only one that keeps refusing the write, since a hidden repo may be public now."""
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
    return state or ("public" if cached == "public" else None)


def repo_name(text):
    """A repo's name without the .git of its address or the period of a sentence it ends."""
    return re.sub(r"(?:\.git)?\.*\Z", "", text)


def repo_from(text):
    """(host, owner, name) of a repo named as owner/name, a host path or a URL, or None. A host
    without a dot, or with github.com in its name, is an SSH alias or another name of GitHub's."""
    value = text.strip("\"'")
    if OWNER_NAME.fullmatch(value):
        owner, name = value.split("/")
        return "github.com", owner, repo_name(name)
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
    return host, parts[0], repo_name(parts[1])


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


def union(*resolvers):
    """The resolver of every repo the given ones give."""
    return lambda look: list(dict.fromkeys(repo for resolve in resolvers for repo in resolve(look)))


def unknown_repo(_look):
    return [None]


def unread_options(_look):
    """The resolver of a gh write whose repo cannot be told, since its options cannot be read."""
    return [UNREAD_OPTIONS]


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


def possible(resolve):
    """The resolver of the repos a write may go to, by names it does not settle on. One that holds a
    listed word counts as unknown, since asking GitHub about it would send the word."""
    return lambda look: [None if repo and look.words.search("/".join(repo)) else repo
                         for repo in resolve(look)]


def folder_repos(folders, for_gh=False):
    """The resolver of the repos a write from any of the folders may go to. Of several, each is one
    it only may go to."""
    found = union(*[lambda look, folder=folder: look.repos(folder, for_gh) for folder in folders])
    return lambda look: (possible(found) if len(folders) > 1 or len(found(look)) > 1 else found)(look)
