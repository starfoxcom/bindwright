"""A Markdown section the repo moved without editing it, whose text the templates changed: git's line
merge reports a clash at the section's old place, though the old text still stands word for word at
the new one. The Python twin of moved.js; a test runs both on the same cases."""

import re
from functools import reduce

from keep import KeepError, MARKER_LINE, bare, clash_from, fence_after, kept_sections

# A line that opens a section, underlines its heading or draws a rule between two.
_EDGE = re.compile(r" {0,3}(?:#{1,6}(?:[ \t]|$)|(?:=+|-+)[ \t]*$)")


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


def _place_of(section, lines):
    """Where a section stands in `lines`, -1 unless it is there word for word and its first line stands
    only once."""
    if lines.count(section[0]) != 1:
        return -1
    at = lines.index(section[0])
    return at if lines[at:at + len(section)] == section else -1


def _is_same_section(old, now):
    """Whether both texts open a section and hold the same section edges. Text the templates added
    before the section, or a section they added beside it, would otherwise move along with it."""
    old_edges, edges = ([line for line in lines if _EDGE.match(line)] for lines in (old, now))
    return bool(_EDGE.match(old[0]) and _EDGE.match(now[0])) and old_edges == edges


def _is_whole(lines, at, count):
    """Whether the `count` lines from `at` run up to the next section or the end of the text, both ends
    outside code, where a comment reads as a heading."""
    if any(reduce(fence_after, lines[:end], "") for end in (at, at + count)):
        return False
    following = next((line for line in lines[at + count:] if _has_text(line)), None)
    return following is None or bool(_EDGE.match(following))


def _touches_kept(lines, at, count):
    """Whether any of the `count` lines from `at` belongs to a kept section, its markers included.
    Markers that do not pair up may keep any line, so they count as touching: the clash stays and the
    update goes on."""
    try:
        kept = kept_sections("\n".join(lines), "the merged text")
    except KeepError:
        return True
    return any(first <= at + count and last > at for first, last in kept)


def _moved_place(clash, parts, base):
    """Where the section a clash is about stands now: its part, its place there and its length. None
    unless the clash covers a whole section of `base`, its heading included, where the repo has nothing
    now, that section stands whole in the repo's text outside every clash and kept section, and the
    templates' text is the same section."""
    old, changed = ([bare(line) for line in _trimmed(clash[side])] for side in ("base", "theirs"))
    if any(_has_text(line) for line in clash["lines"]) or not old or not changed:
        return None
    if not _is_same_section(old, changed) or not _is_whole(changed, 0, len(changed)):
        return None
    rows = [(part, at) for part in parts for at in range(len(part["lines"]))]
    repo = [bare(line) for part in parts for line in part["lines"]]
    before, now = _place_of(old, base), _place_of(old, repo)
    if before < 0 or now < 0:
        return None
    if not _is_whole(base, before, len(old)) or not _is_whole(repo, now, len(old)):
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
    base = [bare(line) for line in texts[1].split("\n")]
    ending = "\r" if "\r\n" in texts[0] else ""
    conflicts = merged[1]
    for clash in [part for part in parts if "base" in part]:
        place = _moved_place(clash, parts, base)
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
