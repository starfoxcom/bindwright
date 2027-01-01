"""The words of a shell command, as the helper's parser gives them, and what they may hold."""

import codecs
import os
import re
from collections import Counter, namedtuple

from private_words.repos import home_path, json_object, MAX_READ, program, run, seconds_left

PARSE_SECONDS = 15
PUSH_COMMANDS = frozenset({"pushd", "push-location"})
POP_COMMANDS = frozenset({"popd", "pop-location"})
FOLDER_COMMANDS = frozenset({"cd", "chdir", "set-location", "sl"}) | PUSH_COMMANDS | POP_COMMANDS
RUNNERS = frozenset({"sudo", "doas", "env", "command", "exec", "time", "timeout", "nohup", "nice",
                     "ionice", "stdbuf", "setsid", "xargs", "winpty"})
PROGRAMS = frozenset({"git", "gh"}) | FOLDER_COMMANDS
# How a command's options are read. switches: the one-letter options that take no value. joined: those
# whose value is only ever joined to them. longs: the long options that take the next word.
Options = namedtuple("Options", "switches joined longs")
MAX_PATH = 260
MAX_FOLDERS = 16
# How far into a word its one-letter options are read, so a long run of letters stays fast.
MAX_LETTERS = 10
# A PowerShell value that is one string, where the parser says it may be several words.
ONE_STRING = re.compile(r'"(?:[^"\x60]|\x60.|"")*"|\'(?:[^\']|\'\')*\'|@(["\'])\r?\n.*\n\1@', re.DOTALL)
HERE_STRING = re.compile(r"@'\r?\n.*\n'@", re.DOTALL)
# One with nothing in it for PowerShell to fill in.
PLAIN_STRING = re.compile(r'"[^"$\x60]*"|\'[^\']*\'')
NUMBER = re.compile(r"[\d.]+")
VARIABLE = re.compile(r"\$\{?(?:\w+:)?(\w+)")
# A mention of a PowerShell variable, with the sign after it when the line sets it there.
MENTION = re.compile(VARIABLE.pattern + r"\}?\s*(=?)")
# The text between the marks of a PowerShell here-string.
HERE_TEXT = re.compile(r"@(['\"])\r?\n(?:(.*)\r?\n)?\1@", re.DOTALL)
# A part of a PowerShell text that is built at run time, or that a backtick changes.
FILLED_PART = re.compile(
    r"(\x60.|\$\{[^}]*\}|\$\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\$[$^?]|\$[\w:]+|\$)", re.DOTALL)
# A backslash, of an odd number, that stands before a quote mark or at the end.
OPEN_END = re.compile(r"(?<!\\)(?:\\\\)*\\(?:\r?\n)?(?:[\"']|\Z)")
# An empty text, as a PowerShell value may hold one.
EMPTY_TEXT = re.compile(r"([\"'])\1|\(\s*\)|::Empty\b", re.IGNORECASE)
# The end of a bare PowerShell word such as dir\'a b\', which the parser splits inside the quotes.
CUT_QUOTE = re.compile(r"[^\"']*\\[\"']")
# A part of a word that is a variable or what a command prints, and a word made of these and plain text.
BUILT_PART = r"\$(?:\{\w+\}|\w+(?!\w)|[@*#?])|\$\([^(){}$\\\x60]*\)"


def readable_words(more):
    """The pattern of a word that shows what it may hold. more is the pattern of what a shell takes as
    plain text, bare and between double quotes, beyond the characters read as plain in every shell."""
    return re.compile(r"(?:[\w./:#@%+=,~*?\[\]-]|" + more + "|" + BUILT_PART
                      + r"|\"(?:[^\"$\\\x60]|" + more + "|" + BUILT_PART + r")*\")+")


# A backslash is plain text in PowerShell. One at the end of a word or in front of a quote is not:
# Windows PowerShell 5.1 can then join the words after it, a --repo among them, to this one.
READABLE = {"bash": readable_words("(?!)"), "powershell": readable_words(r'\\(?!"|\Z)')}
QUOTED_HEREDOC = re.compile(r"\$\(\s*cat <<-?\s*([\"'])(\w+)\1\n.*?\n?\s*\2\s*\)", re.DOTALL)
# The start of a line whose folder commands are sure to have run, in the line's own shell: after
# comments and set options, one after another, each before && or ; or a line break.
SURE_FOLDERS = re.compile(
    r"(?:[ \t\r\n]*(?:\#[^\n]*\n|set[ \t]+-[^\n;&|]*[;\n]|"
    r"(?:" + "|".join(sorted(FOLDER_COMMANDS)) + r")(?:[ \t]+(?:\"[^\"\n]*\"|'[^'\n]*'|[^\s;&|<>()\"'#]+))*"
    r"(?:[ \t]*\d?>[ \t]*(?:&\d|[^\s;&|<>()]+))*[ \t]*(?:&&|;|\r?\n|\|\|[ \t]*(?:exit|return)[ \t\d]*[;\n])))*",
    re.IGNORECASE)
# A folder command that opens a statement.
FOLDER_START = re.compile(r"(?:^|[;\n]|&&)\s*(?:" + "|".join(sorted(FOLDER_COMMANDS)) + r")(?![\w.-])", re.IGNORECASE)
# The uses of & that start no background job: && and a pipe or redirect, and in PowerShell a call.
JOINED_SIGN = re.compile(r"(?<![\\\x60])(?:&&|\|&|[<>]&|&>)")
CALL_SIGN = re.compile(r"((?:\A|[;|({,\n]|&&|\s=)\s*)&(?!&)")
QUOTED = re.compile(r"'[^']*'|\"[^\"]*\"")
# What makes it unsure where a quoted text of a line ends.
UNSURE_QUOTES = re.compile(r"\\[\"'\\]|[\x60#]|\$[({]|<<|@[\"']")
# The key of the endings of a variable a line does not set.
UNSEEN_NAME = ""
NO_NODE = "Node 18 or later is not on PATH: install Node, then run /bindwright:update"
NO_PARSER = "Bindwright's helper is missing: run /bindwright:update to install it"
BROKEN = "the parser gave no reading"
UNREAD = "the parser found syntax it cannot read"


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
    if data is None or not all(isinstance(data.get(key), list) for key in ("assignments", "commands")):
        return None
    is_read = all(isinstance(words, list) and all(isinstance(word, (str, dict)) for word in words)
                  for words in data["commands"])
    return data if is_read else None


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
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            value = item.get("value") if isinstance(item.get("value"), (str, dict)) else ""
            value = source(value)[1:-1] if PLAIN_STRING.fullmatch(source(value)) else value
            values.setdefault(item["name"].split(":")[-1].strip("${}").upper(), []).append(value)
    return values


def source(word):
    """The text a word puts on a command: its value, or the source of a word built at run time."""
    return word if isinstance(word, str) else str(word.get("dynamic", ""))


def readings(word):
    """The texts a word may hold a listed word in: its value, or for a word built at run time its
    source, its text without quotes and the words bash makes of its braces, since a quote or a brace
    inside a word can hide one in the source."""
    return [word] if isinstance(word, str) else [
        source(word), str(word.get("shape", "")), *map(str, word.get("braces") or [])]


def is_built(word):
    """Whether a word's text is only known at run time: not a quoted heredoc, $'...' or @'...'@."""
    # The parser marks a bare number too, which PowerShell passes as it is.
    if isinstance(word, str) or NUMBER.fullmatch(source(word)) or HERE_STRING.fullmatch(source(word)):
        return False
    if is_many(word):
        return True
    text = QUOTED_HEREDOC.sub("", source(word))
    text = text[2:] if text.startswith("$'") else text
    return "$" in text or "\x60" in text or text[:1] in ("(", "@")


def is_text(word):
    return isinstance(word, str)


def is_readable(word, line):
    """Whether a word shows what it may hold: plain text, variables and what simple commands print. One in
    any other form, such as $'...', may be an option or a repo nobody sees."""
    return isinstance(word, str) or not has_braces(word) and bool(READABLE[line.shell].fullmatch(source(word)))


def has_braces(word):
    """Whether bash makes words of a word's braces, options among them, as of {-F,notes.md}."""
    return isinstance(word, dict) and bool(word.get("hasBraces"))


def shape(word):
    """A word as the program sees it, without its quotes and with a NUL for each part built at run
    time, braces included. Every option, setting, name and address is read from it."""
    if isinstance(word, str):
        return word
    return "\0" if has_braces(word) else str(word.get("shape", "\0"))


def is_option(word):
    text = shape(word)
    return len(text) > 1 and text.startswith("-")


def part_of(text):
    """A part of a word's shape as a word: plain text unless something in it is built at run time."""
    return {"dynamic": text, "shape": text} if "\0" in text else text


def is_many(word):
    """Whether a word may turn into several, options among them, such as $ARGS."""
    return has_braces(word) or isinstance(word, dict) and bool(word.get("canBeMany"))


def may_split(word, line):
    """Whether a word may put options of its own on a command. A PowerShell variable stays one word
    when each value the line gives it is one string, as a list is not."""
    if not is_many(word) or line.shell != "powershell":
        return is_many(word)
    if NUMBER.fullmatch(source(word)) or HERE_STRING.fullmatch(source(word)):
        return False
    name = VARIABLE.fullmatch(source(word))
    values = line.values.get(name.group(1).upper(), []) if name else []
    return not values or not all(is_one_string(value, line) for value in values)


def may_be_anything(args, held, line, known=None):
    """Whether a word built at run time may hold an option or a target: any that may split, and any
    that is not among the held ones, the values of options. The word at known is left out."""
    return any(index != known and (may_split(word, line) or (
        is_built(word) and not is_option(word) and index not in held))
               for index, word in enumerate(args))


def elsewhere(pattern, line, words):
    """What a pattern finds in a line beyond the given words, so a variable may hold it. A command
    inside one of the words is not read as part of that word."""
    found = Counter(pattern.findall(line.raw))
    for word in words:
        is_plain = not is_built(word) and not is_many(word) or (
            line.shell == "powershell" and "$(" not in source(word) and is_one_string(word, line))
        found -= Counter(pattern.findall(source(word) if is_plain else shape(word)))
    return list(found.elements())


def is_one_string(word, line):
    """Whether a value is one string, which the parser cannot tell for one in PowerShell's double
    quotes."""
    return not is_many(word) or line.shell == "powershell" and bool(ONE_STRING.fullmatch(source(word)))


def command_name(words):
    """The lower-case program a command runs, without a Windows extension ('' when it is built at run
    time). A program in a folder built at run time is known by its own name."""
    name = os.path.basename(shape(words[0]).replace("\\", "/")).lower() if words else ""
    if "\0" in name:
        return ""
    root, extension = os.path.splitext(name)
    return root if extension in (".exe", ".cmd", ".bat", ".com") else root + extension


def unwrap(words):
    """(the words from the git, gh or folder command a runner such as timeout or sudo starts, the
    variables set before it, by name). There are no words when it starts none of these, and a command
    no runner starts is given back as it is."""
    if command_name(words) not in RUNNERS:
        return words, {}
    at = next((index for index in range(1, len(words))
               if command_name(words[index:index + 1]) in PROGRAMS), None)
    if at is None:
        return [], {}
    # In sudo -u git git commit, the first git is a user.
    while command_name(words[at + 1:at + 2]) in PROGRAMS:
        at += 1
    own = {}
    for word in words[1:at]:
        name, equals, value = shape(word).partition("=")
        if equals and not is_option(word):
            own[name] = [part_of(value)]
    return words[at:], own


def may_use_background(line):
    """Whether an & of a line may send a list to the background, where its cd changes no folder of the
    line. Any & counts that is not seen to do something else."""
    raw = line.raw if UNSURE_QUOTES.search(line.raw) else QUOTED.sub("", line.raw)
    if line.shell == "powershell":
        raw = CALL_SIGN.sub(r"\1", raw)
    return "&" in JOINED_SIGN.sub("", raw)


def expand_path(text):
    """A path with ~ at the home folder and, on Windows, a Git Bash drive (/c/x) as C:/x. A text that
    cannot be a path stays as it is."""
    if text.startswith("~"):
        try:
            return os.path.expanduser(text)
        except ValueError:
            # Linux and macOS look the text after the ~ up as a user, and refuse a NUL or half a character.
            return text
    drive = len(text) >= 2 and text[0] == "/" and text[1].isalpha() and text[2:3] in ("", "/")
    if os.name == "nt" and drive:
        return text[1].upper() + ":" + text[2:]
    return text


def change_folder(folder, args):
    """The folder after cd, pushd, Set-Location or chdir; None when the target is not literal."""
    target = next((word for word in args if not is_option(word)), None)
    if folder is None or not isinstance(target, str) or target == "-":
        return None
    return os.path.normpath(os.path.join(folder, expand_path(target)))


class Folders:
    """The folder each command of a line runs in. Only folder commands that open the line are sure to
    hold. From any other one on, every folder reached so far counts, and the next one may start from
    each of them."""

    def __init__(self, session, line):
        self.reached = [session]
        self.pushed = []
        opening = re.sub(r"#[^\n]*", "", SURE_FOLDERS.match(line.raw).group())
        self.sure = 0 if may_use_background(line) else len(FOLDER_START.findall(opening))

    def follow(self, name, args):
        """Moves to the folders a folder command gives, those not there yet included."""
        if name in PUSH_COMMANDS:
            self.pushed.append(self.reached)
        if name in POP_COMMANDS:
            moved = self.pushed.pop() if self.pushed else [None]
        else:
            moved = [change_folder(folder, args) for folder in self.reached]
        self.sure -= 1
        if self.sure < 0:
            moved = self.reached + moved
        reached = list(dict.fromkeys(moved))
        # Each cd that may not run can double the folders, so past the limit the rest are one unknown.
        self.reached = reached if len(reached) <= MAX_FOLDERS else [*reached[:MAX_FOLDERS], None]

    def now(self):
        """The folders a command here may run in; None among them is one that cannot be known."""
        return tuple(self.reached)


def option_in(word, options):
    """(the option a word holds that may take a value, the value joined to it or None, whether it takes
    the next word). Letters are read one by one, and the first that is no switch takes the rest. One
    built at run time is never taken to have the next word, so it hides no option or address."""
    text = shape(word)
    if text.startswith("--"):
        name, equals, _ = text.partition("=")
        return name, after_mark(word, "=") if equals else None, not equals and name in options.longs
    letters = text[1:].lstrip(options.switches)
    name, rest = letters[:1], letters[1:]
    if rest:
        return "-" + name, part_of(rest[1:] if rest[0] == "=" and len(rest) > 1 else rest), False
    return "-" + name, None, name not in ("", "\0") and name not in options.joined


def option_values(args, options):
    """(option, its value, index of the word holding it) of each option that has one or whose name is
    built at run time, read as git and gh read them: the word an option takes is its value whatever it
    starts with, and none follows a --. The value is None when no word follows."""
    found, index = [], 0
    while index < len(args) and shape(args[index]) != "--":
        if is_option(args[index]):
            name, value, takes_next = option_in(args[index], options)
            if takes_next:
                index += 1
                value = args[index] if index < len(args) else None
            if takes_next or value is not None or "\0" in name:
                found.append((name, value, index))
        index += 1
    return found


def text_parts(word):
    """A PowerShell word without its quotes, as plain texts with a part built at run time between each two.
    A value that is no single text, such as 'a' + $B, is one such part."""
    text = source(word)
    if is_text(word):
        return [text.rstrip("\"'")]
    here = HERE_TEXT.fullmatch(text)
    if here:
        quote, text = here.group(1), here.group(2) or ""
    elif ONE_STRING.fullmatch(text):
        quote, text = text[0], text[1:-1]
    elif shape(word) != "\0":
        quote, text = None, text.rstrip("\"'")
    else:
        return ["", text, ""]
    return [text] if quote == "'" else FILLED_PART.split(text)


def ending(text):
    """A text cut down to what decides whether it takes in the next word: a space when it may hold one,
    else an x when it holds anything else, then the last of an odd number of backslashes at its end."""
    front = text.rstrip("\\")
    return (" " if re.search(r"[\s\0]", text) else "x"[:len(front)]) + "\\" * ((len(text) - len(front)) % 2)


def built_endings(part, values):
    """The endings of a part built at run time: a variable's own, or for anything else those of a text that
    may hold a space. That one may also end in a backslash when one stands before a quote in the part, and
    be empty when the part holds an empty text. A variable it uses brings either of them too."""
    name = VARIABLE.fullmatch(part.rstrip("}"))
    if name:
        return values.get(name.group(1).upper(), values[UNSEEN_NAME])
    used = {end for name in VARIABLE.findall(part) for end in values.get(name.upper(), values[UNSEEN_NAME])}
    found = {" "}
    if OPEN_END.search(part) or any(end.endswith("\\") for end in used):
        found.add(" \\")
    if EMPTY_TEXT.search(part) or "" in used:
        found.add("")
    return found


def endings(word, values):
    """The ending of each text a PowerShell word may be. values: the endings of each variable, by name, and at
    UNSEEN_NAME those of any the line does not set."""
    found = {""}
    for index, part in enumerate(text_parts(word)):
        ends = built_endings(part, values) if index % 2 else {ending(part)}
        found = {ending(front + end) for front in found for end in ends}
    return found


def used_before_set(line):
    """The variables a line uses before it sets them, or in the first value it gives them, by name."""
    signs = {}
    for name, sign in MENTION.findall(line.raw):
        signs.setdefault(name.upper(), sign)
    return {name for name, given in line.values.items() if not signs.get(name) or any(
        used.upper() == name for word in given[:1] for used in VARIABLE.findall(source(word)))}


def variable_endings(line):
    """The endings of each variable a line sets, by name. What one held before the line counts when the line
    uses that. Two values of a name also count joined, since += adds the second to the first."""
    # A loop or a pipeline may give a variable any text of the line.
    unseen = {" ", " \\"} if OPEN_END.search(line.raw) else {" "}
    earlier = {name: unseen for name in used_before_set(line)}
    given = {name: words for name, words in line.values.items() if name != "NULL"}
    values, before = {"NULL": {""}, UNSEEN_NAME: unseen, **{name: earlier.get(name, set()) for name in given}}, None
    while values != before:
        before = dict(values)
        for name, words in given.items():
            ends = {end for word in words for end in endings(word, values)} | earlier.get(name, set())
            values[name] = ends | {ending(front + end) for front in ends for end in ends}
    return values


def is_cut(args, line):
    """Whether the parser split a bare PowerShell word that ends in a backslash: inside a quote that
    follows a backslash, or at a space behind a backtick."""
    texts = [source(word) for word in args]
    cut = [re.escape(text) for text in texts if CUT_QUOTE.fullmatch(text)] + [
        re.escape(front) + r"\s" + re.escape(back) for front, back in zip(texts, texts[1:])
        if front.endswith("\x60") and ending(back).endswith("\\")]
    return any(re.search(r"(?<!\S)" + text + r"(?!\S)", line.raw) for text in cut)


def takes_in_next(args, line):
    """Whether Windows PowerShell 5.1 joins the words after one of these to it: it puts quotes around a
    word with a space, and a backslash at the end of it then makes the closing quote plain text."""
    if line.shell != "powershell":
        return False
    values = variable_endings(line)
    return is_cut(args[:-1], line) or any(" \\" in endings(word, values) for word in args[:-1])


def hides_option(args, options, line, known=None):
    """Whether an option may stand where a command's words do not show it: in a name built at run time,
    in braces, in a word that takes in the next ones, or in one nobody can read that is not the value of
    an option. The word at known is left out of that last check alone."""
    if takes_in_next(args, line):
        return True
    taken = option_values(args, options)
    held = {index for _, _, index in taken} | {known}
    return any("\0" in name for name, _, _ in taken) or any(
        has_braces(word) or index not in held and not is_readable(word, line) for index, word in enumerate(args))


def joined_values(text, switches):
    """What a text such as -am"text" may join to a one-letter option: the rest after each letter that
    has only switches in front of it."""
    found = []
    for at in range(1, min(len(text), MAX_LETTERS)) if re.match("-[A-Za-z]", text) else ():
        found.append(text[at + 1:])
        if text[at] not in switches:
            break
    return found


def flag_values(args, names, options):
    """(value, index of the word holding it) of each use of the named options."""
    return [(value, index) for name, value, index in option_values(args, options) if name in names]


def copies(folders, path):
    """The bytes of the file a path names in each of the folders that holds one, cut just past the
    limit."""
    found = []
    for folder in dict.fromkeys(folders) if isinstance(path, str) and path != "-" else ():
        place = os.path.join(folder or "", expand_path(path))
        try:
            if os.path.isfile(place):
                with open(place, "rb") as handle:
                    found.append(handle.read(MAX_READ + 1))
        except OSError:
            continue
    return found


def plain_text(data):
    """The text of a file's bytes, or None when they are not UTF-8 text or pass the limit."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None
    return None if "\0" in text or len(data) > MAX_READ else text


def likely_text(data):
    """The start of a file as each program may read it: as UTF-8, as UTF-16 behind its mark, or as both
    UTF-8 and Windows's western code page. Any other file with a NUL is binary and holds no text."""
    text, start = plain_text(data), data[:MAX_READ]
    if text is not None:
        return text
    if start.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return start.decode("utf-16", "replace")
    return "" if b"\0" in start else "\n".join(start.decode(code, "replace") for code in ("utf-8", "cp1252"))


def is_placed(folders, path):
    """Whether it is known which file a path names: a plain one, in folders that are known."""
    return isinstance(path, str) and (None not in folders or os.path.isabs(expand_path(path)))


def read_file(folders, path):
    """The text of a file, with the copy of each folder a write may run in; None unless every one of
    them is known and holds it as plain text."""
    texts = list(map(plain_text, copies(folders, path))) if is_placed(folders, path) else []
    return "\n".join(texts) if texts and None not in texts and len(texts) == len(set(folders)) else None


def after_mark(word, mark="[@<]"):
    """The word for what a word holds after its first mark, such as the file after an @."""
    text, seen = (re.split(mark, form, maxsplit=1)[-1] for form in (source(word), shape(word)))
    return text if isinstance(word, str) else {**word, "dynamic": text, "shape": seen}


def contents(names, folders):
    """The text of every name that is a file in one of the folders."""
    short = [name for name in dict.fromkeys(names) if 0 < len(name) <= MAX_PATH]
    return [likely_text(data) for name in short for data in copies(folders, name)]
