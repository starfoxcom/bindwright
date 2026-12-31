"""The writes to GitHub in a shell command: what each one publishes and the repos it may go to."""

import os
import re
from collections import namedtuple

from private_words.repos import (
    API_HOST, folder_repos, NAME, named_repo, possible, union, unknown_repo,
    unnamed_repo)
from private_words.words import (
    after_mark, change_folder, CMDLETS, command_name, contents, elsewhere, flag_values, FOLDER_COMMANDS,
    Folders, is_built, is_many, is_option, line_values, may_be_anything,
    parse_shell, PROGRAMS, read_file, shape, source, SWITCHES, unwrap,
    VARIABLE)

# What xargs adds to the command it runs.
XARGS_WORDS = [{"dynamic": "$@", "shape": "\0", "canBeMany": True}]
RUNNER_MOVES = ("-C", "-D", "--chdir")
GIT_GLOBAL_VALUES = frozenset({"-C", "-c", "--git-dir", "--work-tree", "--namespace",
                               "--exec-path", "--config-env"})
GIT_TAG_READS = frozenset({"-l", "--list", "-d", "--delete", "-v", "--verify", "-n", "--contains",
                           "--no-contains", "--merged", "--no-merged", "--points-at"})
GIT_NOTES_WRITES = frozenset({"add", "append", "edit"})
GH_ACTIONS = {
    "pr": frozenset("create new edit comment review merge close reopen ready revert".split()),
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
REPO_PAGE = re.compile(r"https?://(?:www\.)?github\.com\.?(?::\d*)?/\S+", re.IGNORECASE)
# A place in a line that names a repo, and the repo when it is plain text.
PLAIN_REPO = r"(" + NAME + "/" + NAME + r"(?![\w.$\x60\0-]))?"
REPO_LINK = re.compile(r"(?<![\w.-])(?:(?:www\.)?github\.com\.?(?::\d*)?|"
                       r"api\.github\.com\.?(?::\d*)?/repos)/" + PLAIN_REPO, re.IGNORECASE)
# A gh option that names a repo, and not a word such as PowerShell's -Raw or -Recurse.
REPO_OPTION = re.compile(r"(?<![\w-])(?:--repo\b|-[" + SWITCHES + r"]*R(?![A-Za-z]+(?![\w./-])))")
# The programs whose own -R has nothing to do with a repo's name.
R_PROGRAMS = frozenset("chgrp chmod chown cp diff grep less ls rm rsync".split())
API_START = r"(?:https?://)?(?:[^/@]*@)?api\.github\.com\.?(?::\d*)?(?![^/])"
API_MENTION = re.compile(r"api\.github\.com", re.IGNORECASE)
ENDPOINT = re.compile("(?:" + API_START + ")?/?(?:repos/|repositories/|graphql\\b)")
# A word that opens with a part built at run time, so all of it may be an address.
BUILT_ADDRESS = re.compile(r"(?:--url=|-Uri:)?(?:https?://)?(?:[\w.:@%][\w.:@%-]*)?\0", re.IGNORECASE)
# A web address whose host is plain text.
PLAIN_ADDRESS = re.compile(r"(?:--url=|-Uri:)?https?://[^/\0]+(?:/|\Z)", re.IGNORECASE)
WEB_ADDRESS = re.compile(r"(?:--url=|-Uri:)?(" + API_START + ".*)", re.IGNORECASE)
ADDRESS_START = re.compile(r"^.*?\brepos/[^/]+/[^/?#\"']+")
# Any letters joined to a curl option, and those of its switches that take no value.
JOINED = r"-[A-Za-z0-9#:]*"
CURL_SWITCHES = r"-[0-46#:aBfgGiIjJklLMnNOpqRsSvVZ]*"
HTTP_SENDS = re.compile(JOINED + r"[dFTXK]|--(?:config|data|json|form|upload-file|post|body|request|method)|"
                        r"-(?i:me|b|inf|form)")
HTTP_METHOD = re.compile(JOINED + r"X|--request|--method")
HTTP_GET = re.compile(JOINED + r"G|--get")
CMDLET_SENDS = re.compile(r"-(?i:me|b|inf|form|cu)")
HTTP_READS = re.compile("(?i:" + JOINED + r"X|--request|--method|-Method)[ =:]?[\"']?(?i:GET|HEAD)"
                        r"(?=[\s\"'()<>|;&,{}\x60]|\Z)")
# A curl or wget word that names a file to send, after @ or <, and an option whose value is one, apart
# or joined to it.
HTTP_FILE = re.compile("(?:" + JOINED + r"|[\w\[\].-]+=)?[@<]")
HTTP_FILE_JOINED = re.compile(CURL_SWITCHES + r"[TK](?!\d*\Z)")
HTTP_FILE_OPTION = re.compile(r"--(?:[\w-]*-file|config)|" + JOINED + r"[TK]|-(?i:inf\w*)")
# A word such as pr or status, which only git, gh and their like take right after their name.
SUBCOMMAND = re.compile(r"[a-z][a-z-]*")
# The git subcommands that may write, and an option a gh api call sends something with.
GIT_WRITES = frozenset({"commit", "merge", "tag", "notes"})
API_SENDS = re.compile(r"-[XfF]|--(?:method|field|raw-field|input)")
RUN_TIME_PART = re.compile(r"\$\{?\w+\}?")
FILE_NAME = re.compile(r"[^\s\"'|&<>()]*\.\w+")
HEREDOC = re.compile(r"<<-?\s*[\"']?(\w+)[\"']?[^\n]*\n.*?\n?\s*\1\b", re.DOTALL)
TOKEN_ENDS = re.compile(r"[\s\"'()<>|;&=@,{}\x60]+")
NOT_READ = "a command that could not be read ({})"
UNSEEN = "`{}`, a file that cannot be read before the command runs,"
UNSURE_FOLDER = " It may run in more than one folder here: name the folder with git -C or a plain cd."
IN_DOUBT = (" Part of this write's text is only known when it runs, so the whole command and its files"
            " were checked: run the write alone, with its text in it or in a file that already exists.")
# values: every value the line gives each variable, as words, by name in capitals. own: those a runner
# such as env gives the command itself.
Line = namedtuple("Line", "raw shell commands values own")
# text: what the write publishes. resolve: gives its repos. blank: the words that name its files and
# repo. names: the files among its words. given: the files its options publish, as words. doubt: its text
# may hold more than its words show. sources: the folders its files are read from.
Write = namedtuple("Write", "text resolve blank names given doubt sources")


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
    return Write("\n".join(texts), resolve, blank, names, [path for path, _ in given if path is not None],
                 any(map(is_built, args)) or "-" in pieces or None in [text for _, text in given], sources)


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
    if "GIT_DIR" in line.values or not isinstance(subcommand, str):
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


def gh_folder(folders, line):
    """The resolver of the repo gh picks by itself: the GH_REPO a runner gives this command, else the
    folder's, and any GH_REPO of the line or of the session. The line does not show whether gh gets
    one set any other way, as before another command, without an export or after the write."""
    if "GH_REPO" in line.own:
        return union(*map(named_repo, line.own["GH_REPO"]))
    session = os.environ.get("GH_REPO")
    values = line.values.get("GH_REPO", []) + ([session] if session else [])
    return union(*[possible(named_repo(value)) for value in values], folder_repos(folders, for_gh=True))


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
    picked += [possible(named_repo(shape(args[index]))) for index in pages]
    if may_be_anything(args, texts, line):
        picked += other_repos(line, args)
    return union(*picked), {index for _, index in flagged}


def other_repos(line, own):
    """The resolvers of the repos a line names outside a write's own literal words, any of which a
    variable of the write may hold: each address, each repo a gh command names, and an unknown one
    for a --repo that is no option of the line's commands."""
    named, options = [named_repo(link) for link in elsewhere(REPO_LINK, line, own)], []
    for words in (unwrap(whole)[0] for whole in line.commands):
        options += repo_option_words(words)
        if command_name(words) == "gh":
            named += [named_repo(value) for value, _ in flag_values(words, "R", ("--repo",))]
            named.append(api_repo(words[1:]))
    return [possible(resolve) for resolve in named if resolve] + (
        [unknown_repo] if elsewhere(REPO_OPTION, line, options) else [])


def api_repo(args):
    """The resolver of the repo a gh api call names; None for another command, for an address of
    no repo and for one gh fills in from its folder."""
    at = api_address(args) if args[:1] == ["api"] else None
    if at is None or is_filled(address_path(shape(args[at]))):
        return None
    return address_target(shape(args[at]), None)


def is_filled(path):
    """Whether an API address takes its repo from the folder gh runs in."""
    return path[:1] == ["repos"] and path[1:3] in (["{owner}", "{repo}"], [":owner", ":repo"])


def repo_option_words(words):
    """The words of a command whose -R or --repo is its own: all of git's and gh's, and the options
    of a program that has its own -R."""
    name = command_name(words)
    return words if name in ("git", "gh") else list(filter(is_option, words)) if name in R_PROGRAMS else []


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
    own = gh_folder(folders, line)
    resolve = own if is_filled(path) else address_target(shape(args[at]), own) if at else None
    if resolve is None:
        return None
    write = build_write([*args[:at], without_repo(args[at]), *args[at + 1:]], set(),
                        flag_values(args, None, ("--input",)) + field_files(args), folders, folders, resolve)
    reads = api_reads(args) if path != ["graphql"] else only_reads(
        gh_queries(args, folders, line), write.text)
    # A variable alone in the address's place may hold options too.
    known = None if is_many(args[at]) and shape(args[at]).startswith("\0") else at
    return None if reads and not may_be_anything(args, API_VALUES, line, known) else write


def field_files(args):
    """(file, index of the word) of each field of a gh api call that takes its value from a file."""
    return [(after_mark(value), index) for value, index in flag_values(args, "F", ("--field",))
            if value is not None and "=@" in shape(value)]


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
    is_get = any(map(HTTP_GET.fullmatch, texts))
    patterns = [] if name in CMDLETS else [HTTP_METHOD if is_get else HTTP_SENDS]
    if is_powershell and not texts[0].lower().endswith(".exe"):
        patterns.append(CMDLET_SENDS)
    return any((is_powershell and source(word).startswith("@")) or (
        any(pattern.match(text) for pattern in patterns)
        and not HTTP_READS.match(text + " " + following))
               for word, text, following in zip(words, texts, texts[1:] + [""]))


def http_files(words):
    """(file, index of the word) of each file a web request sends."""
    found = []
    for index, word in enumerate(words[1:], 1):
        if HTTP_FILE_OPTION.fullmatch(shape(word).partition("=")[0]) and "=" in shape(word):
            found.append((after_mark(word, "="), index))
        elif command_name(words) not in CMDLETS and (HTTP_FILE.match(shape(word)) or re.match(
                r"--data-urlencode [^=@]+@", f"{shape(words[index - 1])} {shape(word)}")):
            found.append((after_mark(word), index))
        elif command_name(words) not in CMDLETS and HTTP_FILE_JOINED.match(shape(word)):
            found.append((after_mark(word, HTTP_FILE_JOINED), index))
        elif HTTP_FILE_OPTION.fullmatch(shape(words[index - 1])) and not shape(word).isdigit():
            found.append((word, index))
    return found


def may_reach_api(words, line):
    """Whether a web request may go to the GitHub API: the line names its host, or reads it with gh
    api and the request has no plain address of its own, so what was read may hold it."""
    reads = any(command_name(own) == "gh" and own[1:2] == ["api"]
                for own, _ in map(unwrap, line.commands))
    return API_HOST in line.raw.lower() or reads and not any(
        PLAIN_ADDRESS.match(shape(word)) for word in words)


def http_write(words, folders, line):
    """The Write of a web request that changes a repo through the GitHub API; else None. It goes to
    each API address written in it, and to an unknown one when a variable may hold another."""
    if not may_reach_api(words, line) or not http_changes(words, line.shell):
        return None
    matches = {index: WEB_ADDRESS.match(shape(word)) for index, word in enumerate(words)}
    addresses = {index: match.group(1) for index, match in matches.items() if match}
    found = [address_target(address, unknown_repo) for address in addresses.values()]
    targets = [target for target in found if target]
    may_hold_another = any(is_many(word) or BUILT_ADDRESS.match(shape(word))
                           for index, word in enumerate(words) if index not in addresses)
    if may_hold_another:
        known = [word for whole in line.commands if command_name(unwrap(whole)[0]) in PROGRAMS
                 for word in whole]
        is_unknown = not targets or elsewhere(API_MENTION, line, known)
        targets += other_repos(line, words) + ([unknown_repo] if is_unknown else [])
    write = build_write([without_repo(word) if index in addresses else word
                         for index, word in enumerate(words)], set(), http_files(words), folders, folders,
                        union(*targets))
    is_graphql = ["graphql"] in map(address_path, addresses.values())
    queries = re.findall(r'query\\*"\s*:\s*\\*"([^"]*)', write.text)
    return write if targets and not (is_graphql and only_reads(queries, write.text)) else None


def names_write(text, programs=None):
    """Whether a text names git or gh, unless the programs are given, beside a word it writes with, or
    GitHub's API beside an option that sends something, wherever in it they stand."""
    words = set(TOKEN_ENDS.split(HTTP_READS.sub(" ", text)))
    programs = programs or {command_name([word]) for word in words}
    if "git" in programs and words & GIT_WRITES:
        return True
    if "gh" in programs and (any(group in words and actions & words for group, actions in GH_ACTIONS.items())
                             or "api" in words and any(map(API_SENDS.match, words))):
        return True
    return API_HOST in text.lower() and any(
        HTTP_SENDS.match(word) or CMDLET_SENDS.match(word) for word in words)


def value_words(value):
    """The words in a variable's value, each with a variable of its own as one built at run time."""
    words = [word.strip("\"'") for word in source(value).split()]
    return [{"dynamic": word, "shape": RUN_TIME_PART.sub("\0", word)} if "$" in word else word
            for word in words]


def has_subcommand(words, values):
    """Whether a subcommand follows the program of a command, or the first word of a value that holds
    its program, so that it is no web request."""
    seconds = [group[1] for group in [words, *map(value_words, values)] if len(group) > 1]
    return any(SUBCOMMAND.fullmatch(shape(word)) and shape(word) not in PROGRAMS for word in seconds)


def built_write(words, folders, line):
    """The Write of a command whose program is built at run time, when its words or the values the line
    gives its variables name a write. Which program that is stays open, so its repo is unknown, and
    so is the folder of its files when a -C may move it."""
    values = [words[0]] + [value for name in VARIABLE.findall(source(words[0]))
                           for value in line.values.get(name.upper(), [])]
    args = [word for value in values for word in value_words(value)] + words[1:]
    # A word with a space in it is text, such as a message, past the option it may be joined to.
    plain = " ".join(re.match(r"-[\w-]*|", text).group() if re.search(r"\s", text) else text
                     for text in map(source, args))
    is_named = names_write(plain, ("git", "gh"))
    is_web = not has_subcommand(words, values[1:]) and may_reach_api(words, line) and names_write(
        plain + " " + API_HOST)
    if not is_named and not is_web:
        return None
    files = [(path, index) for path, index in flag_values(
        args, "F", ("--file", "--body-file", "--notes-file", "--input"))
             if path is not None and "=" not in shape(path)] + field_files(args)
    files += http_files(args) if is_web else []
    sources = (None,) if any(shape(word).startswith("-C") for word in args) else folders
    return build_write(args, set(), files, sources, folders, unnamed_repo)._replace(doubt=True)


def unseen_file(write):
    """The name of a file an option of a write publishes that cannot be read before the line runs, or
    None."""
    return next((source(path).strip("\"'").replace("\0", "...") for path in write.given
                 if path != "-" and read_file(write.sources, path) is None), None)


def line_text(write, line, folders, cleared):
    """All a line could publish: the command without the paths it only visits, and every file it
    names. A bare name stays in, since the text may hold it."""
    raw, visited = line.raw, [word for word in write.blank + cleared if "/" in word or "\\" in word]
    for word in visited:
        raw = raw.replace(word, " ", 1)
    words = [word for words in line.commands for word in words if isinstance(word, str)]
    values = [source(value) for given in line.values.values() for value in given]
    names = TOKEN_ENDS.split(HEREDOC.sub("", line.raw)) + words
    # The words as a program gets them, since a quote inside one hides a listed word in the raw line.
    received = [word for word in words + values if word not in visited]
    return "\n".join([raw, *received, *contents(names, folders)])


def is_named_twice(name, line):
    """Whether a line names a file more than once, as when it writes the file first."""
    short = os.path.basename(name.replace("\\", "/"))
    return bool(short) and line.raw.count(short) > 1


def is_doubtful(write, line):
    """Whether a write may publish text its own words do not show."""
    escapes = line.shell == "powershell" and re.search(r"\x60[nrt]", line.raw)
    return write.doubt or bool(escapes) or any(is_named_twice(name, line) for name in write.names)


def write_of(words, folders, line):
    """The Write of one command, or None when it writes nothing to GitHub."""
    name, args = command_name(words), words[1:]
    if name in ("git", "gh"):
        return (git_write if name == "git" else gh_write)(args, folders, line)
    if name in PROGRAMS:
        return http_write(words, folders, line)
    return built_write(words, folders, line) if words and not name else None


def write_checks(write, line, folders, cleared):
    """The checks of one write that may run in the given folders."""
    checks = [(write.text, write.resolve, UNSURE_FOLDER if len(folders) > 1 and
               write.resolve is not unnamed_repo else "")]
    if is_doubtful(write, line):
        checks.append((line_text(write, line, folders, cleared), write.resolve, IN_DOUBT))
    unseen = unseen_file(write)
    if unseen is not None:
        checks.append((None, write.resolve, UNSEEN.format(unseen)))
    return checks


def shell_plan(command, shell, look):
    """The (text, resolve, note) checks of a shell command that may write to GitHub. One that nobody
    could read and that names a write has neither a text nor a repo."""
    commands, assignments, note = parse_shell(command, shell, look)
    if note is not None:
        return [(None, None, NOT_READ.format(note))] if names_write(command) else []
    line = Line(command, shell, commands, line_values(assignments), {})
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
        with_own = line._replace(own=own, values={
            **line.values, **{name.upper(): given for name, given in own.items()}})
        write = write_of(words, here, with_own)
        pairs += write_checks(write, line, here, cleared) if write else []
    return pairs
