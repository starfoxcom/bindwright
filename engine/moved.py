"""A Markdown section the repo moved without editing it, whose text the templates changed: git's line
merge reports a clash at the section's old place, though the old text still stands word for word at
the new one. The Python twin of moved.js; a test runs both on the same cases."""

import re

from keep import (FRONT_EDGE, FRONT_OPENER, KeepError, MARKER_LINE, bare, clash_from, fence_after,
                  kept_sections)

_HEADING = re.compile(r"(#{1,6})(?:[ \t]|$)")
# Any line that may read as a heading, in code or not, and one that underlines the heading above it or
# draws a rule.
_HEADING_LIKE = re.compile(r" {0,3}(?:#{1,6}(?:[ \t]|$)|<h[1-6])", re.I)
_UNDERLINE = re.compile(r" {0,3}(?:=+|-+)[ \t]*$")


def _parts_of(lines, labels):
    """The merge as parts in order. Each part's "lines" are the repo's side; a clash also has the
    "base" and "theirs" sides, and "raw", its lines with git's markers."""
    names = [bare(line) for line in lines]
    parts = []
    plain = []
    at = 0
    while at < len(lines):
        clash = clash_from(names, at, labels)
        if clash is None:
            plain.append(lines[at])
            at += 1
            continue
        middle, split, end = clash
        parts.append({"lines": plain})
        parts.append({
            "lines": lines[at + 1:middle],
            "base": lines[middle + 1:split],
            "theirs": lines[split + 1:end],
            "raw": lines[at:end + 1],
        })
        plain = []
        at = end + 1
    return parts + [{"lines": plain}]


def _has_text(line):
    return bool(line.strip(" \t\r"))


def _trimmed(lines):
    """The lines, without the blank ones at either end."""
    texts = [at for at, line in enumerate(lines) if _has_text(line)]
    return lines[texts[0]:texts[-1] + 1] if texts else []


def _headings(lines):
    """The lines that may read as a heading, an underlined one with its underline."""
    return [line for i, line in enumerate(lines)
            if _HEADING_LIKE.match(line) or any(_UNDERLINE.match(near) for near in lines[i:i + 2])]


def _is_same_section(old, now):
    """Whether both texts open with the same line and hold the same headings, or lines that may read as
    one. Text the templates added before the section, or a section they added beside it, would otherwise
    move along with it."""
    return old[0] == now[0] and _headings(old) == _headings(now)


def _heading_levels(lines):
    """The level of each line that is a `#` heading, 0 for any other line, one in code or front matter
    included."""
    fence = ""
    is_in_front = bool(FRONT_OPENER.match(lines[0]))
    levels = []
    for at, line in enumerate(lines):
        if is_in_front:
            is_in_front = at == 0 or not FRONT_EDGE.match(line)
            levels.append(0)
            continue
        fence = fence_after(fence, line)
        found = None if fence else _HEADING.match(line)
        levels.append(len(found.group(1)) if found else 0)
    return levels


def _is_whole(lines, at, count):
    """Whether the `count` lines from `at` open with a heading and run up to the next one that is no part
    of them, or to the end of the text."""
    levels = _heading_levels(lines)
    following = next((i for i in range(at + count, len(lines)) if _has_text(lines[i])), None)
    highest = min((level for level in levels[at:at + count] if level), default=0)
    return levels[at] > 0 and (following is None or 0 < levels[following] <= highest)


def _place_of(section, lines):
    """Where a section stands in `lines`, -1 unless it is there word for word as a whole one and its
    heading stands only once."""
    if lines.count(section[0]) != 1:
        return -1
    at = lines.index(section[0])
    is_there = lines[at:at + len(section)] == section
    return at if is_there and _is_whole(lines, at, len(section)) else -1


def _touches_kept(lines, at, count):
    """Whether any of the `count` lines from `at` belongs to a kept section, its markers included.
    Markers that do not pair up may keep any line, so they count as touching: the clash stays and the
    update goes on."""
    try:
        kept = kept_sections("\n".join(lines), "the merged text")
    except KeepError:
        return True
    return any(first <= at + count and last > at for first, last in kept)


def _moved_place(clash, parts, base, templates):
    """Where the section a clash is about stands now: its part, its place there and its length. None
    unless the clash covers a whole section of `base`, its heading included, where the repo has nothing
    now, that section stands whole in the repo's text outside every clash and kept section, and the
    clash holds the same section of `templates`, whole too: git may have merged the rest of it at the old
    place."""
    old, changed = ([bare(line) for line in _trimmed(clash[side])] for side in ("base", "theirs"))
    if any(_has_text(line) for line in clash["lines"]) or not old or not changed:
        return None
    if not _is_same_section(old, changed):
        return None
    rows = [(part, at) for part in parts for at in range(len(part["lines"]))]
    repo = [bare(line) for part in parts for line in part["lines"]]
    now = _place_of(old, repo)
    if now < 0 or _place_of(old, base) < 0 or _place_of(changed, templates) < 0:
        return None
    part, at = rows[now]
    is_in_one_part = rows[now + len(old) - 1][0] is part and "base" not in part
    if not is_in_one_part or _touches_kept(repo, now, len(old)):
        return None
    return part, at, len(old)


def settle_moved_clashes(merged, labels, texts):
    """Settles each clash of a `git merge-file --diff3` result, its text and number of conflicts, that
    is about a section the repo only moved: the templates' new text takes the old one's place where it
    now stands, and nothing is left where the clash was. Every other clash stays as it is.
    `labels` and `texts` are the merge's own, the repo's first. Settles none when a text holds a line
    that reads as a marker, since git's markers then cannot be told from it."""
    if not merged[1] or any(MARKER_LINE.search(text) for text in texts):
        return merged
    parts = _parts_of(merged[0].split("\n"), labels)
    base, templates = ([bare(line) for line in text.split("\n")] for text in texts[1:])
    ending = "\r" if "\r\n" in texts[0] else ""
    conflicts = merged[1]
    for clash in [part for part in parts if "base" in part]:
        place = _moved_place(clash, parts, base, templates)
        if place is None:
            continue
        part, at, count = place
        text = [bare(line) + ending for line in _trimmed(clash["theirs"])]
        # The file's last line may have no line ending.
        if not part["lines"][at + count - 1].endswith("\r"):
            text[-1] = bare(text[-1])
        part["lines"][at:at + count] = text
        del clash["base"]
        conflicts -= 1
    return "\n".join(line for part in parts for line in part.get("raw" if "base" in part else "lines")), conflicts
