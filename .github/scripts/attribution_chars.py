"""The characters the Attribution check accepts in a commit message, PR title or PR body.

This repo's own local guard (`.claude/hooks/attribution-chars.py`) reads this file, so a text the
check would refuse is refused before it is pushed. The `No AI attribution` workflow
(`.github/workflows/attribution.yml`) loads this file from `develop`, not from the pull request's
branch, so a change here governs the check once it merges. Not a template: no other project
gets it.
"""

import html
import re

# Printable ASCII with tabs and line ends, and the symbols English text uses: Latin-1 signs,
# punctuation, currency, arrows, box lines, shapes, dingbats and emoji (with their joiner,
# presentation selector and keycap mark). Left out: letters of other alphabets, invisible and
# direction characters, math and technical symbols, the ordinal indicators and the micro sign,
# emoji drawn as letters (flags, boxed and squared letters), which could spell a name, and the
# symbols Unicode reads as letters (× ‖ ₨ ₶ ╳), which could glue onto one.
ACCEPTED = [(0x20, 0x7E), (0xA0, 0xA5), (0xA7, 0xA9), (0xAB, 0xAC), (0xAE, 0xB4), (0xB6, 0xB9), (0xBB, 0xBF),
            (0xF7, 0xF7), (0x2009, 0x2009), (0x2010, 0x2015), (0x2017, 0x2027), (0x202F, 0x202F),
            (0x2030, 0x2046), (0x2049, 0x2049), (0x20A0, 0x20A7), (0x20A9, 0x20B5), (0x20B7, 0x20C0),
            (0x20E3, 0x20E3), (0x2122, 0x2122),
            (0x2190, 0x21FF), (0x231A, 0x231B), (0x2328, 0x2328), (0x23CF, 0x23CF), (0x23E9, 0x23F3),
            (0x23F8, 0x23FA), (0x2500, 0x2572), (0x2574, 0x257F), (0x2934, 0x2935), (0x25A0, 0x25FF),
            (0x2600, 0x27BF), (0x2B05, 0x2B07), (0x2B1B, 0x2B1C), (0x2B50, 0x2B50), (0x2B55, 0x2B55),
            (0xFE0F, 0xFE0F), (0x1F300, 0x1F6FF), (0x1F780, 0x1FAFF)]

ENTITY = re.compile(r"&(#[0-9]{1,8}|#[xX][0-9A-Fa-f]{1,8}|[A-Za-z][A-Za-z0-9]*);")


def foreign(text):
    """The first character outside the accepted ones, if any."""
    for c in text:
        if c not in "\t\n\r‍" and not any(a <= ord(c) <= b for a, b in ACCEPTED):
            return c
    return None


def entity(m):
    """An entity as GitHub's Markdown shows it."""
    name = m.group(1)
    if name[0] != "#":
        return html.unescape(m.group(0)) if name + ";" in html.entities.html5 else m.group(0)
    n = int(name[2:], 16) if name[1] in "xX" else int(name[1:])
    return chr(n) if 0 < n < 0x110000 and not 0xD800 <= n < 0xE000 else "�"


def readings(text):
    """The text as written, with every entity decoded, and as GitHub's Markdown shows it: GitHub
    decodes an entity only when it ends in ";" (a known name, or a number of up to eight digits);
    inside an HTML block, like a browser, it also decodes numbers and the old names without one."""
    return [text, html.unescape(text), ENTITY.sub(entity, text)]


def first_foreign(text):
    """The first character outside the accepted ones in any reading of the text, if any."""
    return next(filter(None, map(foreign, readings(text))), None)


def refusal(where, odd):
    """The check's words for a text that uses a character it does not accept."""
    return f"{where} uses '{odd}' (U+{ord(odd):04X}), outside English text, common symbols and emoji"
