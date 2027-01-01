# Python twin of keep.js. The parts of a set-up repo that belong to the
# project, which /bindwright:update never changes: whole files listed in
# .bindwright/owned, and sections of shared files between keep markers.
# Standard library only.

import re

from model import JS_WHITESPACE

OWNED = ".bindwright/owned"


def owned_patterns(text):
    """One pattern per line, a repo path from the root; blank lines and lines
    starting with # are skipped. `*` matches within one path segment, `**`
    across segments, `?` one character other than "/", and a pattern ending
    in "/" covers everything under that folder."""
    lines = (line.strip(JS_WHITESPACE) for line in text.split("\n"))
    return [line.lstrip("/") for line in lines if line and not line.startswith("#")]


_SPECIAL = set(".+^${}()|[]\\")


def _pattern_regex(pattern):
    p = pattern + "**" if pattern.endswith("/") else pattern
    out = []
    i = 0
    while i < len(p):
        c = p[i]
        if p.startswith("**", i):
            # "**/" also matches no folder at all, so "a/**/b" covers "a/b".
            slash = p.startswith("/", i + 2)
            out.append("(?:.*/)?" if slash else ".*")
            i += 3 if slash else 2
            continue
        if c == "*":
            out.append("[^/]*")
        elif c == "?":
            out.append("[^/]")
        else:
            out.append("\\" + c if c in _SPECIAL else c)
        i += 1
    return re.compile("".join(out), re.DOTALL)


def is_owned(path, patterns):
    """True when the repo path matches any pattern from owned_patterns."""
    return any(_pattern_regex(p).fullmatch(path) for p in patterns)


_OPEN = "bindwright:keep"
_CLOSE = "bindwright:end-keep"


class KeepError(ValueError):
    pass


def kept_sections(text, file):
    """A line holding `bindwright:keep` opens a kept section and a line holding
    `bindwright:end-keep` closes it, inside whatever comment the file's
    language uses. Returns [first, last] line numbers (1-based, marker lines
    included). Nested, unopened or unclosed markers fail, naming the line."""
    sections = []
    opened = 0
    for n, line in enumerate(text.split("\n"), 1):
        if _CLOSE in line:
            if not opened:
                raise KeepError("%s line %d: %s without a %s before it" % (file, n, _CLOSE, _OPEN))
            sections.append([opened, n])
            opened = 0
        elif _OPEN in line:
            if opened:
                raise KeepError("%s line %d: %s inside the section opened on line %d" % (file, n, _OPEN, opened))
            opened = n
    if opened:
        raise KeepError("%s line %d: %s is never closed" % (file, opened, _OPEN))
    return sections


def bare(line):
    """The line without the carriage return a Windows line ending leaves on it."""
    return line[:-1] if line.endswith("\r") else line


def _is_only_kept(lines):
    """Whether every line is blank or part of a kept section that opens and closes here."""
    is_inside = False
    for line in lines:
        if _CLOSE in line:
            if not is_inside:
                return False
            is_inside = False
        elif _OPEN in line:
            if is_inside:
                return False
            is_inside = True
        elif not is_inside and line.strip(" \t\r"):
            return False
    return not is_inside


# A line that may be a table row or indented code, where the templates can set again what a kept section sets.
# Indented code always has a tab or four spaces in a row, also behind a quote or list marker.
_NOT_PROSE = re.compile(r"\||\t| {4}")

# A code fence at the left edge, and the lines that may start code any other way: a fence further in or a
# line that holds two, HTML for code or a comment left open, and any line that starts with `<`, since it may
# open an HTML block, where a fence opens nothing. A comment that closes on its line opens none.
_FENCE = re.compile(r"`{3,}(?=[^`]*$)|~{3,}")
_OTHER_FENCE = re.compile(r"^[\uFEFF \t>*+\-0-9.)]+(?:`{3}|~{3})|\r[^\n]")
_CODE_HTML = re.compile(
    r"<(?:pre|script|style|textarea|code|samp|kbd|tt)\b|<!--(?![^\n]*-->)", re.I | re.A)
_HTML_BLOCK = re.compile(r"^[\uFEFF ]*<(?!!--[^\n]*-->)")
_UNSURE = "?"


def fence_after(opened, line):
    """The fence still open after a line: its characters, "" for none, or _UNSURE for good once a
    line may have started code in a way not followed here, since one question too many beats
    settling inside code."""
    if opened == _UNSURE or _OTHER_FENCE.search(line) or _CODE_HTML.search(line):
        return _UNSURE
    if not opened and _HTML_BLOCK.search(line):
        return _UNSURE
    found = _FENCE.match(line)
    mark = found.group() if found else ""
    if not opened:
        return mark
    return "" if mark.startswith(opened) and not line[len(mark):].strip(" \t\r") else opened


def _beside_kept(ours, base, theirs):
    """The lines that settle a clash where the repo only put kept sections above or below lines
    the templates changed: the sections stay, and the templates' lines take the place of the old
    ones. None when the repo changed anything else there, or when the old lines fit in more than
    one spot."""
    if any(_NOT_PROSE.search(line) for line in base + theirs):
        return None
    if not base or not any(_OPEN in line for line in ours):
        return None
    fits = []
    for at in range(len(ours) - len(base) + 1):
        above, below = ours[:at], ours[at + len(base):]
        if ours[at:at + len(base)] == base and _is_only_kept(above) and _is_only_kept(below):
            fits.append(above + theirs + below)
    return fits[0] if len(fits) == 1 else None


# The first line of a bulleted list item at the left edge. Numbered ones are out, since an added one shifts the
# rest, and so is a line of bullets alone: `- - -` draws a rule.
_ITEM = re.compile(r"[-*+] (?![-*+ \t\r]*$)[^ \t\r]")


def _runs_on(lines, at):
    """Whether the item above line `at` may run on there, right below it or after blank lines, so it is
    longer than a line. Another clash may hold the rest of it."""
    found = next((i for i in range(at, len(lines)) if lines[i].strip(" \t\r")), None)
    if found is None or _ITEM.match(lines[found]):
        return False
    return found == at or lines[found].startswith((" ", "\t", "<" * 7 + " "))


def _with_added(reworded, base, added, reworded_text, added_text):
    """`reworded` with the items `added` has beyond `base` put in at their places, None unless `added` holds
    every item of `base` as it was, in order, and more. None too when an item one side changed or
    added already stands in the other side's whole text, `reworded_text` or `added_text`, since the
    merge would then hold it twice."""
    out = []
    at = 0
    for item in added:
        if at < len(base) and item == base[at]:
            out.append(reworded[at])
            at += 1
        elif item in reworded_text.split("\n"):
            return None
        else:
            out.append(item)
    added_lines = added_text.split("\n")
    if any(item != old and item in added_lines for item, old in zip(reworded, base)):
        return None
    return out if at == len(base) and len(added) > len(base) else None


def _beside_reworded(ours, base, theirs, texts):
    """See besideReworded in keep.js: a clash where one side only added list items and the other holds
    as many as before."""
    if not base or not all(_ITEM.match(line) for line in [*ours, *base, *theirs]):
        return None
    if len(ours) == len(base):
        return _with_added(ours, base, theirs, texts[0], texts[2])
    return _with_added(theirs, base, ours, texts[2], texts[0]) if len(theirs) == len(base) else None


def _line_index(lines, mark, start):
    """The first line from `start` on that equals the mark, -1 for none or a negative start."""
    return next((i for i in range(start, len(lines)) if lines[i] == mark), -1) if start >= 0 else -1


def clash_from(lines, at, labels):
    """Where the clash that opens on line `at` of a `git merge-file --diff3` result has its middle, split
    and end marker lines, None when none opens there. `lines` come without their line endings; `labels`
    are the merge's own, the repo's first."""
    if lines[at] != "<<<<<<< " + labels[0]:
        return None
    middle = _line_index(lines, "||||||| " + labels[1], at)
    split = _line_index(lines, "=======", middle)
    end = _line_index(lines, ">>>>>>> " + labels[2], split)
    return None if end < 0 else (middle, split, end)


# A line of a text that reads as one git writes around a clash.
MARKER_LINE = re.compile(r"(?:^|\n)(?:<{7} |\|{7} |>{7} |={7}\r?(?:\n|$))")

# How a text with front matter opens, and the line at each end of it. Editors put a byte-order mark before
# the first and spaces after either, so both are read loosely: a miss would settle a clash between two keys.
FRONT_OPENER = re.compile(r"\uFEFF?\s*---")
FRONT_EDGE = re.compile(r"\uFEFF?---[ \t]*\r?$")


def settle_kept_clashes(merged, labels, texts):
    """Git reports changes on neighbouring lines as a clash, so a kept section right beside a line
    the templates changed clashes though neither side touched the other's text, and so does a list
    item one side added beside one the other side reworded. Settles those clashes in a
    `git merge-file --diff3` result, its text and number of conflicts, and leaves every
    other one as it is. `labels` and `texts` are the merge's own, the repo's first. Settles none when
    a text holds a line that reads as a marker, since git's markers then cannot be told from it.
    Settles none in code or front matter either, whose lines the templates may set again: front
    matter ends at its second edge line outside every clash, and a clash that holds a fence leaves
    the rest of the text unsure."""
    if not merged[1] or any(MARKER_LINE.search(text) for text in texts):
        return merged
    lines = merged[0].split("\n")
    names = [bare(line) for line in lines]
    edges = 2 if any(FRONT_OPENER.match(text) for text in texts) else 0
    fence = ""
    out = []
    conflicts = 0
    at = 0
    while at < len(lines):
        clash = clash_from(names, at, labels)
        if clash is None:
            fence = fence_after(fence, lines[at])
            if edges and not fence and FRONT_EDGE.match(lines[at]):
                edges -= 1
            out.append(lines[at])
            at += 1
            continue
        middle, split, end = clash
        if any(fence_after("", line) for line in lines[at + 1:end]):
            fence = _UNSURE
        settled = None
        if not edges and not fence:
            sides = (lines[at + 1:middle], lines[middle + 1:split], lines[split + 1:end])
            settled = _beside_kept(*sides)
            if settled is None and not _runs_on(lines, end + 1):
                settled = _beside_reworded(*sides, texts)
        if settled is None:
            conflicts += 1
            settled = lines[at:end + 1]
        out.extend(settled)
        at = end + 1
    return "\n".join(out), conflicts
