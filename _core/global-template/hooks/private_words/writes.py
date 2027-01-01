"""The writes to GitHub in a shell command: what each one publishes and the repos it may go to."""

import os
import re
from collections import namedtuple
from string import ascii_lowercase, ascii_uppercase

from private_words.repos import (
    folder_repos, NAME, named_repo, possible, union, unknown_repo)
from private_words.words import (
    after_mark, change_folder, command_name, contents, elsewhere, flag_values, FOLDER_COMMANDS,
    Folders, has_braces, hides_option, is_built, is_many, is_option, is_text, joined_values, line_values,
    may_be_anything, may_join_words, may_split, NUMBER, option_in, option_values, Options, parse_shell, read_file,
    readings, shape, source, unwrap)

# What xargs adds to the command it runs.
XARGS_WORDS = [{"dynamic": "$@", "shape": "\0", "canBeMany": True}]
RUNNER_MOVES = re.compile("-[A-Za-z0-9]*[CD]|--ch")
GIT_GLOBAL_VALUES = frozenset({"-C", "-c", "--git-dir", "--work-tree", "--namespace",
                               "--exec-path", "--config-env", "--attr-source"})
GIT_COMMAND = re.compile("[a-z][a-z-]*")
GIT_TAG_READS = frozenset({"-l", "--list", "-d", "--delete", "-v", "--verify", "-n", "--contains",
                           "--no-contains", "--merged", "--no-merged", "--points-at"})
GIT_NOTES_WRITES = frozenset({"add", "append", "edit"})
GH_ACTIONS = {
    "pr": frozenset("create new edit comment review merge close reopen ready revert".split()),
    "issue": frozenset("create new edit comment close reopen develop".split()),
    "release": frozenset("create new edit upload".split()),
}
# The one-letter options of each gh write that take no value.
GH_SWITCHES = {
    "pr create": "defw", "pr new": "defw", "pr comment": "ew", "pr review": "acr", "pr merge": "dmrs",
    "pr close": "d", "pr revert": "d", "issue create": "ew", "issue new": "ew", "issue comment": "ew",
    "issue develop": "cl", "release create": "dp", "release new": "dp",
}
# The long gh options that take a value. --comment is a switch in a review and takes one elsewhere.
GH_LONGS = frozenset(
    "--add-assignee --add-blocked-by --add-blocking --add-label --add-project --add-reviewer "
    "--add-sub-issue --assignee --attach --author-email --base --blocked-by --blocking --body --body-file "
    "--branch-repo --discussion-category --duplicate-of --head --label --match-head-commit --milestone "
    "--name --notes --notes-file --notes-start-tag --parent --project --reason --recover "
    "--remove-assignee --remove-blocked-by --remove-blocking --remove-label --remove-project "
    "--remove-reviewer --remove-sub-issue --repo --reviewer --subject --tag --target --template --title "
    "--type --worktree".split())
GH_REPO_OPTIONS = ("-R", "--repo")
# The options a gh issue develop may have beside its switches. gh also takes hidden ones, and one of
# those names a repo too.
DEVELOP_OPTIONS = frozenset(
    "-b --base --branch-repo -n --name -R --repo --worktree --checkout --list --help".split())
# How the files of a gh command are found when its options are not sure: a letter that is a switch in
# any write is one.
GH_GUESS = Options("".join(GH_SWITCHES.values()), "", GH_LONGS)
# How the repos of a gh command that is no sure write are found: only -R and --repo take the next word.
GH_ANY_REPO = Options(ascii_lowercase, ascii_uppercase.replace("R", ""), frozenset({"--repo"}))
GH_FILE_OPTIONS = ("-F", "--body-file", "--notes-file")
# The long git options that take a value. --squash is a switch in a merge.
GIT_LONGS = frozenset(
    "--author --cleanup --date --file --fixup --format --inter-hunk-context --into-name --local-user "
    "--message --pathspec-from-file --ref --reedit-message --reuse-message --sort --strategy "
    "--strategy-option --template --trailer --unified".split())
GIT_OPTIONS = {
    "commit": Options("aeinopqsvz", "Su", GIT_LONGS), "tag": Options("adefilsv", "n", GIT_LONGS),
    "merge": Options("enqv", "S", GIT_LONGS), "notes": Options("ef", "", GIT_LONGS),
}
API_VALUES = frozenset("-X --method -f --raw-field -F --field -H --header -q --jq -t --template -p "
                       "--preview --input --cache --hostname".split())
API_OPTIONS = Options("i", "", API_VALUES)
# The options of a gh api call that only reads.
API_READS = (API_VALUES - {"-X", "--method", "-f", "--raw-field", "-F", "--field", "--input"}) | {
    "-i", "--include", "--paginate", "--silent", "--slurp", "--verbose"}
REPO_PAGE = re.compile(r"https?://(?:www\.)?github\.com\.?(?::\d*)?/\S+", re.IGNORECASE)
# A place in a line that names a repo, and the repo when it is plain text.
PLAIN_REPO = r"(" + NAME + "/" + NAME + r"(?![\w.$\x60\0-]))?"
REPO_LINK = re.compile(r"(?<![\w.-])(?:(?:www\.)?github\.com\.?(?::\d*)?|"
                       r"api\.github\.com\.?(?::\d*)?/repos)/" + PLAIN_REPO, re.IGNORECASE)
# Letters a line may join in front of a gh option.
SWITCHES = "adefinpqrsvwz"
# A gh option that names a repo, and not a word such as PowerShell's -Raw or -Recurse.
REPO_OPTION = re.compile(r"(?<![\w-])(?:--repo\b|-[" + SWITCHES + r"]*R(?![A-Za-z]+(?![\w./-])))")
# The shape of a word that may be one behind empty parts built at run time: the option, then nothing or
# what may hold the slash of a repo.
REPO_WORD = re.compile("\0+(-[a-z\0]*R|" + "\0*".join("--repo") + ")(?:.*[/\0].*)?", re.DOTALL)
INNER_QUOTE = re.compile(r".[\"'\\\x60].", re.DOTALL)
# The programs whose own -R has nothing to do with a repo's name.
R_PROGRAMS = frozenset("chgrp chmod chown cp diff grep less ls rm rsync".split())
API_START = r"(?:https?://)?(?:[^/@]*@)?api\.github\.com\.?(?::\d*)?(?![^/])"
ENDPOINT = re.compile("(?:" + API_START + ")?/?(?:repos/|repositories/|graphql\\b)")
ADDRESS_START = re.compile(r"^.*?\brepos/[^/]+/[^/?#\"']+")
# The git subcommands that may write, and an option a gh api call sends something with.
GIT_WRITES = frozenset({"commit", "merge", "tag", "notes"})
API_SENDS = re.compile(r"-[XfF]|--(?:method|field|raw-field|input)")
API_GET = re.compile(r"(?:-X|--method)[ =]?[\"']?(?i:GET)(?=[\s\"'()<>|;&,{}\x60]|\Z)")
FILE_NAME = re.compile(r"[^\s\"'|&<>()]*\.\w+")
HEREDOC = re.compile(r"<<-?\s*[\"']?(\w+)[\"']?[^\n]*\n.*?\n?\s*\1\b", re.DOTALL)
# A word of a line that opens with one-letter options, also as a variable's default.
JOINED_WORD = re.compile(r"(?:(?<=:[-=+])|(?<![\w-]))-[A-Za-z][^\s\"']*")
ANY_SWITCHES = GH_GUESS.switches + "".join(options.switches for options in GIT_OPTIONS.values())
TOKEN_ENDS = re.compile(r"[\s\"'()<>|;&=@,{}\x60]+")
NOT_READ = "a command that could not be read ({})"
UNSEEN = "`{}`, a file that cannot be read before the command runs as UTF-8 text of at most a million bytes,"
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


def published_words(args, options, skipped):
    """The texts of the words of a write that are not skipped, and of the values joined to its options."""
    taken = {index for _, value, index in option_values(args, options)
             if value is not None and value is args[index]}
    shown = [(index, text) for index, word in enumerate(args) if index not in skipped for text in readings(word)]
    return [text for _, text in shown] + [
        value for index, text in shown if text[:1] == "-" and index not in taken
        for value in joined_values(text, options.switches)]


def build_write(args, options, skipped, files, sources, folders, resolve):
    """The Write of a command. Its text is every word not skipped, the files its flags give, read in
    the sources, and any file another word names in the folders. It is in doubt when a word is built
    at run time, a given file cannot be read, or the line names one of its files twice, as when it
    writes one."""
    given = [(path, read_file(sources, path)) for path, _ in files]
    skipped = skipped | {index for _, index in files}
    words = published_words(args, options, skipped)
    pieces = [piece for word in words for piece in {word, *re.split("[=@<;]", word)}]
    names = [path for path, _ in given if isinstance(path, str)] + [
        piece for piece in pieces if FILE_NAME.fullmatch(piece)]
    texts = words + [text for _, text in given if text is not None] + contents(pieces, folders)
    blank = [args[index] for index in skipped if index < len(args) and isinstance(args[index], str)]
    return Write("\n".join(texts), resolve, blank, names, [path for path, _ in given if path is not None],
                 any(map(is_built, args)) or "-" in pieces or None in [text for _, text in given], sources)


def git_parts(args, folders):
    """(the subcommand of a git command, the words after it, the folders it runs in). The subcommand is
    one built at run time, among the words, when no word is sure to be it."""
    at, unsure = 0, False
    while at < len(args) and is_option(args[at]):
        option = shape(args[at])
        value = args[at + 1:at + 2] if option in GIT_GLOBAL_VALUES else []
        if option == "-C":
            folders = tuple(change_folder(folder, value) for folder in folders)
        if option.startswith(("--git-dir", "--work-tree")):
            folders = (None,)
        unsure = unsure or "\0" in option.partition("=")[0] or any(map(has_braces, value))
        if any(map(is_many, value)):
            # A value of several words may hold the subcommand, or options in front of it.
            later = [word for word in args[at + 2:] if is_text(word)]
            folders, unsure = (None,), unsure or not GIT_COMMAND.fullmatch((later + [""])[0]) or bool(
                GIT_WRITES.intersection(later[1:]))
        at += 2 if option in GIT_GLOBAL_VALUES else 1
    subcommand = args[at] if at < len(args) else ""
    if unsure or not is_text(subcommand):
        return {"dynamic": "", "shape": "\0"}, args if unsure else args[at:], (None,)
    return subcommand, args[at + 1:], folders


def git_write(args, folders, line):
    """The Write of a git commit or merge, or of a git tag or notes that creates; else None."""
    subcommand, rest, folders = git_parts(args, folders)
    if "GIT_DIR" in line.values:
        folders = (None,)
    if subcommand != "commit" and not git_creates(subcommand, rest):
        return None
    skipped = set()
    if subcommand == "commit":
        end = rest.index("--") if "--" in rest else len(rest)
        skipped = {index for index, word in enumerate(rest) if isinstance(word, str) and (
            index > end or not any(map(is_option, rest[max(0, index - 1):index + 1])))}
    # No folder: a file name in a message is only text, since git reads just the file after -F.
    options = GIT_OPTIONS.get(shape(subcommand), GIT_OPTIONS["commit"])
    write = build_write(rest, options, skipped, flag_values(rest, ("-F", "--file"), options), folders, (),
                        folder_repos(folders))
    return write._replace(doubt=write.doubt or hides_option(rest, options, line))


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


def gh_action(args):
    """The group and the action of a gh command, found as gh finds them: an option in front of them
    takes the next word, unless it holds a = or joined letters. One built at run time may be them."""
    found, index = [], 0
    while index < len(args) and len(found) < 2:
        name, equals, _ = shape(args[index]).partition("=")
        if not is_option(args[index]) or "\0" in name:
            found.append(args[index])
        elif not equals and (name.startswith("--") or len(name) == 2):
            index += 1
        index += 1
    return (found + ["", ""])[:2]


def gh_options(args, line):
    """How the options of a gh write are read; None when its action or an option's name is built at run
    time or an option may be hidden or joined to another word, since a word may then be a repo, a file or
    a text, and for a gh issue develop that is not written out."""
    group, action = gh_action(args)
    if not isinstance(group, str) or not isinstance(action, str) or action not in GH_ACTIONS.get(group, ()):
        return None
    options = Options(GH_SWITCHES.get(f"{group} {action}", ""), "",
                      GH_LONGS if action == "review" else GH_LONGS | {"--comment"})
    is_unread = may_join_words(line) or hides_option(args, options, line) or (
        action == "develop" and not is_written_out(args, options, line))
    return None if is_unread else options


def is_written_out(args, options, line):
    """Whether a gh issue develop shows the repo its branch is made in: each option is a known one, and
    each word is plain text or the value of an option. Any other word may be a --branch-repo."""
    taken = option_values(args, options)
    held = {index for _, _, index in taken}
    names = {name for name, _, _ in taken} | {
        shape(word).partition("=")[0] for index, word in enumerate(args)
        if index not in held and shape(word).startswith("--")}
    return names <= DEVELOP_OPTIONS and not any(
        may_split(word, line) or index not in held and is_built(word) for index, word in enumerate(args))


def gh_target(args, options, folders, line):
    """(resolver, indexes of the words that name the repo): the page address the action is given, else
    every --repo value, else the repo gh picks, each with any page address the command names and any
    repo a word built at run time may hold."""
    taken = option_values(args, options)
    held = {index for name, _, index in taken if name not in (*GH_REPO_OPTIONS, "--branch-repo")}
    given = {index for _, _, index in taken}
    pages = [index for index, word in enumerate(args) if REPO_PAGE.fullmatch(shape(word)) and index not in given]
    # gh issue develop makes its branch in the repo this option names.
    branch = [named_repo(value) for value, _ in flag_values(args, ("--branch-repo",), options)]
    target = [index for index, word in enumerate(args) if not is_option(word) and index not in given][2:3]
    if target and target[0] in pages and not any(may_split(word, line) for word in args[:target[0]]):
        return union(named_repo(shape(args[target[0]])), *branch), set(target)
    flagged = flag_values(args, GH_REPO_OPTIONS, options)
    picked = ([named_repo(value) for value, _ in flagged] or [gh_folder(folders, line)]) + branch
    picked += [possible(named_repo(shape(args[index]))) for index in pages]
    if may_be_anything(args, held, line):
        picked += other_repos(line, args)
        # The value of an option is never an option itself.
        if any(may_be_repo_option(word) for index, word in enumerate(args) if index not in given):
            picked.append(unknown_repo)
    return union(*picked), {index for _, index in flagged}


def other_repos(line, own):
    """The resolvers of the repos a line names outside a write's own literal words, any of which a
    variable of the write may hold: each address, each repo a gh command names, and an unknown one
    for a --repo that is no option of the line's commands."""
    named, options = [named_repo(link) for link in elsewhere(REPO_LINK, line, own)], []
    for words in (unwrap(whole)[0] for whole in line.commands):
        options += repo_option_words(words)
        # The write itself is left out, also when xargs adds a word to it.
        if command_name(words) == "gh" and own[:len(words) - 1] != words[1:]:
            named += [named_repo(value) for value, _ in flag_values(
                words, GH_REPO_OPTIONS, gh_options(words[1:], line) or GH_ANY_REPO)]
            named.append(api_repo(words[1:]))
    return [possible(resolve) for resolve in named if resolve] + (
        [unknown_repo] if elsewhere(REPO_OPTION, line, options) else [])


def may_be_repo_option(word):
    """Whether a word is an option that names a repo once the parts built at run time in it are empty, and
    its quotes split that option, so the line does not show it."""
    option = REPO_WORD.fullmatch(shape(word))
    return bool(option) and (any(part not in source(word) for part in shape(word).split("\0")) or (
        "\0" in option[1] and bool(INNER_QUOTE.search(source(word)))))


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
    """The words of a command whose -R or --repo is its own: those of git and gh, and the options of a
    program that has its own -R. One behind a part built at run time, as in $EMPTY-R, may be read or not."""
    name = command_name(words)
    if name in ("git", "gh"):
        return [word for word in words if not re.match("\0+-", shape(word))]
    return list(filter(is_option, words)) if name in R_PROGRAMS else []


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
    return any(not isinstance(word, str) for word in args[:2] + gh_action(args)) or any(
        name in words and actions & words for name, actions in GH_ACTIONS.items())


def gh_write(args, folders, line):
    """The Write of a gh pr, issue or release change, or of a gh api call; else None."""
    if args[:1] == ["api"]:
        return api_write(args, folders, line)
    if not gh_changes(args):
        return None
    options = gh_options(args, line)
    if options is None:
        return build_write(args, GH_GUESS, set(), flag_values(args, GH_FILE_OPTIONS, GH_GUESS), folders, (),
                           unknown_repo)._replace(doubt=True)
    resolve, named = gh_target(args, options, folders, line)
    # No folder: the files a release adds are left out, as those of a commit are.
    return build_write(args, options, named, flag_values(args, GH_FILE_OPTIONS, options), folders, (), resolve)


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
        args, ("-f", "-F", "--field", "--raw-field"), API_OPTIONS) if value and shape(value).startswith("query=")]
    return [field if field[:1] != "@" else None if None in folders or is_named_twice(field[1:], line)
            else read_file(folders, field[1:]) for field in fields]


def api_address(args):
    """The index of a gh api call's address, None without one: the first word that is neither an
    option nor its value, else, or when that one opens with a part built at run time, any that opens as
    an address."""
    at = 1
    while at < len(args) and is_option(args[at]):
        at += 2 if option_in(args[at], API_OPTIONS)[2] else 1
    if at < len(args) and not shape(args[at]).startswith("\0") and address_target(shape(args[at]), unknown_repo):
        return at
    opens = (index for index, word in enumerate(args) if index and ENDPOINT.match(shape(word)))
    return next(opens, at if at < len(args) else None)


def api_write(args, folders, line):
    """The Write of a gh api call that changes a repo; an address not covered is left alone."""
    at = api_address(args)
    path = address_path(shape(args[at])) if at else []
    own = gh_folder(folders, line)
    resolve = own if is_filled(path) else address_target(shape(args[at]), own) if at else None
    unsure = hides_option(args, API_OPTIONS, line, None if at and shape(args[at]).startswith("\0") else at)
    # Any word may hold the address then, as in -f {body=text,repos/o/tool/issues}.
    if resolve is None and (unsure or at is None and any(map(is_many, args))):
        at, resolve = at or 0, unknown_repo
    if resolve is None:
        return None
    write = build_write([*args[:at], without_repo(args[at]), *args[at + 1:]], API_OPTIONS, set(),
                        flag_values(args, ("--input",), API_OPTIONS) + field_files(args), folders, folders, resolve)
    # A field that shows no plain start, as in $'...', may take its value from a file.
    fields = flag_values(args, ("-F", "--field"), API_OPTIONS)
    if unsure or any("\0" in shape(value) for value, _ in fields if value is not None):
        write = write._replace(doubt=True)
    reads = api_reads(args) if path != ["graphql"] else only_reads(
        gh_queries(args, folders, line), write.text)
    held = {index for _, _, index in option_values(args, API_OPTIONS)}
    # A variable alone in the address's place may hold options too.
    known = None if is_many(args[at]) and shape(args[at]).startswith("\0") else at
    return None if reads and not unsure and not may_be_anything(args, held, line, known) else write


def field_files(args):
    """(file, index of the word) of each field of a gh api call that takes its value from a file."""
    return [(after_mark(value), index) for value, index in flag_values(
        args, ("-F", "--field"), API_OPTIONS)
            if value is not None and "=@" in shape(value)]


def api_reads(args):
    """Whether a gh api call is seen to read: each option is one a read uses, written on its own, or
    a plain GET sends the fields as part of the address."""
    methods = [value for value, _ in flag_values(args, ("-X", "--method"), API_OPTIONS)]
    if methods:
        return all(isinstance(method, str) and method.upper() == "GET" for method in methods)
    return all(shape(word).partition("=")[0] in API_READS for word in args if is_option(word))


def names_write(text):
    """Whether a text names git or gh beside a word it writes with, wherever in it they stand."""
    words = set(TOKEN_ENDS.split(API_GET.sub(" ", text)))
    programs = {command_name([word]) for word in words}
    if "git" in programs and words & GIT_WRITES:
        return True
    return "gh" in programs and (
        any(group in words and actions & words for group, actions in GH_ACTIONS.items())
        or "api" in words and any(map(API_SENDS.match, words)))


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
    words = [text for words in line.commands for word in words for text in readings(word)]
    values = [text for given in line.values.values() for value in given for text in readings(value)]
    joined = [value for text in JOINED_WORD.findall(raw) + words + values
              if text[:1] == "-" for value in joined_values(text, ANY_SWITCHES)]
    names = [name for text in (HEREDOC.sub("", line.raw), *joined) for name in TOKEN_ENDS.split(text)] + words
    # The words as a program gets them, since a quote inside one hides a listed word in the raw line.
    received = [text for text in words + values if text not in visited]
    if line.shell == "powershell":
        received.append(raw.replace("''", "'").replace('""', '"'))
    return "\n".join([raw, *joined, *received, *contents(names, folders)])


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
    writer = {"git": git_write, "gh": gh_write}.get(command_name(words))
    return writer(words[1:], folders, line) if writer else None


def write_checks(write, line, folders, cleared):
    """The checks of one write that may run in the given folders."""
    checks = [(write.text, write.resolve, UNSURE_FOLDER if len(folders) > 1 else "")]
    if line.shell == "powershell":
        checks.append((write.text.replace("''", "'").replace('""', '"'), write.resolve, ""))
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
        before = whole[:len(whole) - len(words)]
        # A runner's word built at run time may move it to another folder or set another repo.
        unsure = any(may_split(word, line) or shape(word).startswith("\0") and not NUMBER.fullmatch(source(word))
                     for word in before)
        own = {**own, "GH_REPO": [{"dynamic": "", "shape": "\0"}]} if unsure else own
        here = (None,) if unsure or any(RUNNER_MOVES.match(shape(word)) for word in before) else folders.now()
        with_own = line._replace(own=own, values={
            **line.values, **{name.upper(): given for name, given in own.items()}})
        write = write_of(words, here, with_own)
        pairs += write_checks(write, line, here, cleared) if write else []
    return pairs
