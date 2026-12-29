"""Checks that the packed plugin holds only the parts listed here, so installing it starts nothing.

Claude Code starts hooks, monitors and servers from files at fixed places in a plugin or from keys
of its manifest, and gains new kinds over time. So this lists what the plugin may hold and refuses
the rest: FILES, Markdown files one folder deep under skills/, and the manifest keys in
MANIFEST_KEYS. Each text is plain UTF-8, no skill holds an `@` file mention, which would attach a
file of the user's, and no skill's frontmatter has a key outside SKILL_KEYS, such as
`allowed-tools`, which would grant the skill permissions by itself.
Everything that runs ships in the helper package. The packer runs this on every pack.

    python tools/plugin_text_check.py DIR      -> lists each problem, exits 1 on any

Standard library only.
"""

import json
import os
import re
import sys

MANIFEST = ".claude-plugin/plugin.json"
ICON = ".claude-plugin/icon.png"
FILES = {MANIFEST, ICON, "README.md", "helper.json"}
SKILL_FILE = re.compile(r"skills/[a-z-]+/[A-Za-z-]+\.md")
FOLDER_MARKER = ".bindwright-pack.txt"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
# Keys that only describe the plugin: none places a component, starts one or installs another plugin.
MANIFEST_KEYS = {
    "name", "displayName", "version", "description", "author", "homepage", "repository", "license",
    "keywords", "documentationUrl", "supportUrl", "privacyPolicyUrl", "termsOfServiceUrl",
}
# The frontmatter keys this plugin's skills use; all are core skill keys.
SKILL_KEYS = {"name", "description", "disable-model-invocation", "argument-hint"}
# The one frontmatter line form the check reads: `key: plain text` or `key: "JSON string"`.
# A plain value holds no `: ` or ` #`, which YAML reads as a nested map or a comment,
# and starts with none of YAML's indicator characters.
FRONTMATTER_LINE = re.compile(r"([a-z][a-z-]*): (\S.*)")
YAML_INDICATORS = "-?:,[]{}#&*!|>'\"%@`"
# An `@` after whitespace or at a line's start, which Claude Code reads in a skill, command or agent as a
# file to attach, a dot file such as `.env` included. `name@marketplace` and an `@` right after a
# backtick are not mentions.
FILE_MENTION = re.compile(r"(?:^|\s)@\S")


def _frontmatter_value_ok(value):
    if value.startswith('"'):
        try:
            return isinstance(json.loads(value), str)
        except ValueError:
            return False
    return value[0] not in YAML_INDICATORS and ": " not in value and " #" not in value and not value.endswith(":")


def _frontmatter_problems(rel, text):
    """The skill's frontmatter lines the check cannot read, else its keys outside SKILL_KEYS."""
    lines = text.split("\n")
    if lines[0] != "---":
        # Parsers read `---` after a BOM or before any whitespace (a form feed, a lone CR, a Unicode
        # space) as an opener, so any first line that starts that way is refused, not skipped.
        looks_open = re.match(r"[﻿\s]*---", lines[0]) is not None
        return ["%s opens its frontmatter with more than an exact --- line" % rel] if looks_open else []
    if "---" not in lines[1:]:
        return ["%s has unclosed frontmatter" % rel]
    body = lines[1:lines.index("---", 1)]
    matches = [FRONTMATTER_LINE.fullmatch(line) for line in body]
    # isprintable() is False for a tab, a lone CR and every other character YAML may read as a line break.
    unread = [
        line for line, m in zip(body, matches)
        if not (line.isprintable() and m and _frontmatter_value_ok(m.group(2)))
    ]
    if unread:
        return ['%s has frontmatter lines outside `key: text` or `key: "JSON string"`: %s' % (rel, " | ".join(unread))]
    extra = [m.group(1) for m in matches if m.group(1) not in SKILL_KEYS]
    return ["%s has frontmatter keys the plugin's skills may not carry: %s" % (rel, ", ".join(extra))] if extra else []


def _manifest_problems(text):
    try:
        manifest = json.loads(text)
    except ValueError:
        manifest = None
    if not isinstance(manifest, dict):
        return ["%s is not a JSON object" % MANIFEST]
    extra = sorted(set(manifest) - MANIFEST_KEYS)
    return ["%s has keys outside the allowed list: %s" % (MANIFEST, ", ".join(extra))] if extra else []


def _text_problems(rel, data):
    if b"\0" in data:
        return ["%s holds a NUL byte" % rel]
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return ["%s is not UTF-8" % rel]
    text = text.replace("\r\n", "\n")
    if rel == MANIFEST:
        return _manifest_problems(text)
    if not SKILL_FILE.fullmatch(rel):
        return []
    problems = [
        "%s:%d holds an @ file mention, which attaches a file" % (rel, number)
        for number, line in enumerate(text.split("\n"), 1)
        if FILE_MENTION.search(line)
    ]
    return problems + (_frontmatter_problems(rel, text) if rel.endswith("/SKILL.md") else [])


def problems_in(files):
    """Every rule `files` ({path in the plugin: bytes}) breaks, as plain lines."""
    out = []
    for rel in sorted(files):
        if rel not in FILES and not SKILL_FILE.fullmatch(rel):
            out.append("%s is not a file the plugin may hold" % rel)
        elif rel == ICON:
            out += [] if files[rel].startswith(PNG_MAGIC) else ["%s is not a PNG image" % rel]
        else:
            out += _text_problems(rel, files[rel])
    return out


def read_folder(root):
    """The files under `root`, but for the marker the packer leaves in a folder pack, which no zip holds."""
    files = {}
    for dirpath, _, filenames in os.walk(root):
        for name in set(filenames) - {FOLDER_MARKER}:
            path = os.path.join(dirpath, name)
            with open(path, "rb") as fh:
                files[os.path.relpath(path, root).replace(os.sep, "/")] = fh.read()
    return files


def main(argv):
    if len(argv) != 1:
        raise SystemExit("usage: plugin_text_check.py DIR")
    found = problems_in(read_folder(argv[0]))
    for line in found:
        print(line)
    if found:
        sys.exit(1)
    print("The plugin holds only the parts it may")


if __name__ == "__main__":
    main(sys.argv[1:])
