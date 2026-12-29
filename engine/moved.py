"""A Markdown section the repo moved without editing it, whose text the templates changed: git's line
merge reports a clash at the section's old place, though the old text still stands word for word at
the new one. The Python twin of moved.js; a test runs both on the same cases."""

import re

from keep import CLOSE, MARKER_LINE, OPEN, line_index

_HEADING = re.compile(r"#{1,6}[ \t]")


def _bare(line):
    return line[:-1] if line.endswith("\r") else line


def _parts_of(lines, labels):
    """The merge as parts in order. Each part's "lines" are the repo's side; a clash also has the
    "base" and "theirs" sides, and "raw", its lines with git's markers."""
    names = [_bare(line) for line in lines]
    parts = []
    plain = []
    at = 0
    while at < len(lines):
        is_clash = names[at] == "<<<<<<< " + labels[0]
        middle = line_index(names, "||||||| " + labels[1], at) if is_clash else -1
        split = line_index(names, "=======", middle)
        end = line_index(names, ">>>>>>> " + labels[2], split)
        if end < 0:
            plain.append(lines[at])
            at += 1
            continue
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


def _trimmed(lines):
    """The lines, without the blank ones at either end."""
    texts = [at for at, line in enumerate(lines) if line.strip(" \t\r")]
    return lines[texts[0]:texts[-1] + 1] if texts else []


def _heading_at(lines, at):
    """The heading the line at `at` stands under, which is the line itself when it is one."""
    return next((line for line in reversed(lines[:at + 1]) if _HEADING.match(line)), None)


def _place_of(text, lines):
    """Where `text` stands in `lines`, and under which heading. None unless both occur exactly once."""
    fits = [at for at in range(len(lines)) if lines[at:at + len(text)] == text]
    heading = _heading_at(lines, fits[0]) if len(fits) == 1 else None
    if heading is None or lines.count(heading) != 1:
        return None
    return fits[0], heading


def _touches_kept(lines, first, count):
    """Whether any of the `count` lines from `first` belongs to a kept section, its markers included."""
    is_inside = False
    for at, line in enumerate(lines[:first + count]):
        is_close = CLOSE in line
        if is_close:
            is_inside = False
        elif OPEN in line:
            is_inside = True
        if at >= first and (is_inside or is_close):
            return True
    return False


def _moved_place(clash, parts, base):
    """Where the text a clash is about stands now: its part, its place there and its length. None
    unless it is in the section it had in `base`, outside every clash and kept section, while the
    clash is in another section."""
    old = [_bare(line) for line in _trimmed(clash["base"])]
    if not old or not _trimmed(clash["theirs"]):
        return None
    rows = [(part, at) for part in parts for at in range(len(part["lines"]))]
    repo = [_bare(line) for part in parts for line in part["lines"]]
    before, now = _place_of(old, base), _place_of(old, repo)
    if before is None or now is None or before[1] != now[1]:
        return None
    first, heading = now
    number = next(i for i, part in enumerate(parts) if part is clash)
    clash_at = sum(len(part["lines"]) for part in parts[:number])
    above = _heading_at(repo, clash_at - 1) if clash_at else None
    is_same_section = above == heading or heading in [_bare(line) for line in clash["lines"]]
    part, at = rows[first]
    is_in_one_part = rows[first + len(old) - 1][0] is part and "base" not in part
    if is_same_section or not is_in_one_part or _touches_kept(repo, first, len(old)):
        return None
    return part, at, len(old)


def settle_moved_clashes(merged, labels, texts):
    """Settles each clash of a `git merge-file --diff3` result, its text and number of conflicts, that
    is about text the repo only moved: the templates' new text takes the old one's place in the
    section it moved with, and the repo's side stays where the clash was. Every other clash stays as
    it is. `labels` and `texts` are the merge's own, the repo's first. Settles none when a text holds
    a line that reads as a marker, since git's markers then cannot be told from it."""
    if not merged[1] or any(MARKER_LINE.search(text) for text in texts):
        return merged
    parts = _parts_of(merged[0].split("\n"), labels)
    base = [_bare(line) for line in texts[1].split("\n")]
    ending = "\r" if "\r\n" in texts[0] else ""
    conflicts = merged[1]
    for clash in [part for part in parts if "base" in part]:
        place = _moved_place(clash, parts, base)
        if place is None:
            continue
        part, at, count = place
        text = [_bare(line) + ending for line in _trimmed(clash["theirs"])]
        # The file's last line may have no line ending.
        if not part["lines"][at + count - 1].endswith("\r"):
            text[-1] = _bare(text[-1])
        part["lines"][at:at + count] = text
        del clash["base"]
        conflicts -= 1
    return "\n".join(line for part in parts for line in part.get("raw" if "base" in part else "lines")), conflicts
