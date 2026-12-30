"""Writes the path helpers from tools/guard_paths.py into every guard, between its markers.

    python tools/sync_guard_paths.py            rewrites each guard whose copy differs
    python tools/sync_guard_paths.py --check    lists them and changes nothing; exit 1 when any differs

After a run, re-bind this repo (`node engine/cli.js --update .`) so its own copies follow.
"""

import ast
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCE = "tools/guard_paths.py"
GUARDS = [
    "_core/global-template/hooks/private_words/repos.py",
    "_core/global-template/hooks/tool-rules.py",
    "_core/global-template/hooks/no_ai_attribution/shell.py",
    "_core/project-template/.claude/hooks/tool-rules.py",
    "_core/project-template/.claude/hooks/no_ai_attribution/shell.py",
    "_core/project-template/.claude/hooks/version-check.py",
    "_core/project-template/.claude/hooks/live-check.py",
    "_core/project-template/.github/scripts/version_check.py",
]
BEGIN = "# Path helpers generated from tools/guard_paths.py in Bindwright's repo by"
END = "# End of the generated path helpers."


def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8", newline="") as fh:
        return fh.read()


def block(eol="\n"):
    """The marked block every guard carries, the source's functions from its first one on,
    with `eol` ending each line, as the guard's own lines end."""
    text = read(SOURCE).replace("\r\n", "\n")
    first = next(node for node in ast.parse(text).body if isinstance(node, ast.FunctionDef))
    helpers = "".join(text.splitlines(keepends=True)[first.lineno - 1:]).rstrip("\n")
    lines = f"{BEGIN}\n# tools/sync_guard_paths.py: edit them there, not here.\n\n\n{helpers}\n\n\n{END}\n"
    return lines.replace("\n", eol)


def defined(text):
    """The names of the functions `text` defines at its top level, one entry per definition."""
    return sorted(node.name for node in ast.parse(text).body
                  if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)))


def synced(text, path):
    """`text` with its block written from the source. Refuses a guard with no block or more than
    one, and one that defines a helper again outside its block, which would replace the copy."""
    start, end = text.find(BEGIN), text.find(END)
    if text.count(BEGIN) != 1 or text.count(END) != 1 or end < start:
        raise SystemExit(f"{path}: needs exactly one generated path helpers block")
    eol = "\r\n" if "\r\n" in text else "\n"
    new = text[:start] + block(eol) + text[text.index("\n", end) + 1:]
    helpers = defined(read(SOURCE))
    if [name for name in defined(new) if name in helpers] != helpers:
        raise SystemExit(f"{path}: a path helper is defined again outside the generated block")
    return new


def main(argv):
    check = argv == ["--check"]
    if argv and not check:
        raise SystemExit(__doc__)
    stale = []
    for path in GUARDS:
        text = read(path)
        new = synced(text, path)
        if new == text:
            continue
        stale.append(path)
        if not check:
            with open(os.path.join(ROOT, path), "w", encoding="utf-8", newline="") as fh:
                fh.write(new)
    for path in stale:
        print(("differs: " if check else "rewrote: ") + path)
    return 1 if check and stale else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
