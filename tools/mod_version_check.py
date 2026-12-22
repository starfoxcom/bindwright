"""Fails a change that edits a mod's code without raising the version its manifest names.

    python tools/mod_version_check.py <base ref>

A mod is a folder under _core/global-template/mods/. Its code is every file in it except its tests
(anything in a tests/ or test-helper/ folder, and any *.test.* or *.spec.* file) and Markdown.
For each mod whose code differs between the merge base of <base ref> and HEAD,
.claude-plugin/plugin.json at HEAD must name an x.y.z version higher than the base's. A mod the
base does not have passes, and so does one the change deletes.
Each line the change adds to a changelog fragment in changelog.d/, or under CHANGELOG.md's
[Unreleased] heading, that cites a mod as
"(<mod> x.y.z, #N)" or "(<mod> x.y.z)" must name the version that mod's manifest names at HEAD.
Standard library, Python 3.8+.
"""

import argparse
import json
import re
import subprocess
import sys

MODS = "_core/global-template/mods"
VERSION = re.compile(r"(\d+)\.(\d+)\.(\d+)")
TEST_FOLDERS = {"tests", "test-helper"}
TEST_FILE = re.compile(r"\.(test|spec)\.[^.]+$")
CHANGELOG = "CHANGELOG.md"
FRAGMENTS = "changelog.d"
# A citation group is a parenthesis whose comma-separated items include "<mod> x.y.z", as in
# "(tasks 1.13.0, #1822)" or "(session-facts 1.8.0)".
CITATION_GROUP = re.compile(r"\(([^()]*)\)")
CITATION = re.compile(r"^([a-z][a-z0-9-]*) (\d+\.\d+\.\d+)$")


def _git(*args):
    return subprocess.run(["git", *args], capture_output=True, check=True,
                          encoding="utf-8", errors="surrogateescape").stdout


def _is_code(rel):
    """Whether a path inside a mod folder is part of what the mod runs."""
    parts = rel.split("/")
    in_test_folder = any(part in TEST_FOLDERS for part in parts[:-1])
    return not (in_test_folder or TEST_FILE.search(parts[-1]) or rel.endswith(".md"))


def changed_mods(base):
    """The mods whose code differs between the merge base of `base` and HEAD, sorted."""
    # Without --no-renames a file moved out of a mod lists only its new path, so the mod it left
    # would go unchecked. Without -z git quotes an unusual name, and the quote hides its mod.
    diff = _git("diff", "--name-only", "-z", "--no-renames", "%s...HEAD" % base, "--", MODS + "/")
    names = diff.split("\0")
    mods = set()
    for name in names:
        mod, _, rel = name[len(MODS) + 1:].partition("/")
        if rel and _is_code(rel):
            mods.add(mod)
    return sorted(mods)


def version_at(rev, mod):
    """The version tuple the mod's manifest names at `rev`: None when the file is missing, and
    "unreadable" when it names no x.y.z version."""
    try:
        text = _git("show", "%s:./%s/%s/.claude-plugin/plugin.json" % (rev, MODS, mod))
    except subprocess.CalledProcessError:
        return None
    try:
        version = json.loads(text).get("version")
    except (ValueError, AttributeError):
        return "unreadable"
    match = VERSION.fullmatch(version) if isinstance(version, str) else None
    return tuple(int(part) for part in match.groups()) if match else "unreadable"


def _exists_at_head(mod):
    return bool(_git("ls-tree", "-d", "HEAD", "--", "%s/%s" % (MODS, mod)).strip())


def last_release():
    """The newest release tag (v<x.y.z>) HEAD contains, or None. A checkout that fetched no tags
    gets them from origin first."""
    describe = ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "HEAD"]
    for attempt in range(2):
        try:
            return _git(*describe).strip()
        except subprocess.CalledProcessError:
            if attempt == 0:
                subprocess.run(["git", "fetch", "--quiet", "origin", "+refs/tags/v*:refs/tags/v*"],
                               capture_output=True)
    return None


def is_shipped(mod, version, release):
    """Whether HEAD holds the mod's code exactly as `release` shipped it, under the same version,
    as a merge that carries a release back into its integration branch does."""
    if release is None or version_at(release, mod) != version:
        return False
    diff = _git("diff", "--name-only", "-z", "--no-renames", release, "HEAD", "--", "%s/%s/" % (MODS, mod))
    rels = [name[len(MODS) + len(mod) + 2:] for name in diff.split("\0") if name]
    return not any(_is_code(rel) for rel in rels)


def _added_lines(base, path):
    """The lines the change adds to `path` (a file or a folder) since the merge base of `base`."""
    diff = _git("diff", "--unified=0", "%s...HEAD" % base, "--", path)
    return [line[1:].rstrip("\r") for line in diff.splitlines()
            if line.startswith("+") and not line.startswith("+++")]


def changelog_lines_added(base):
    """The changelog lines the change adds: every line added to a fragment in changelog.d/, then
    the lines added under CHANGELOG.md's [Unreleased] heading at HEAD."""
    fragments = _added_lines(base, FRAGMENTS + "/")
    try:
        text = _git("show", "HEAD:./" + CHANGELOG)
    except subprocess.CalledProcessError:
        return fragments
    added = set(_added_lines(base, CHANGELOG))
    lines, inside = fragments, False
    for line in text.splitlines():
        line = line.rstrip("\r")
        if line.startswith("## "):
            inside = line.startswith("## [Unreleased]")
        elif inside and line in added:
            lines.append(line)
    return lines


def citation_problems(base):
    """One line per mod version an added changelog entry (a fragment line or an [Unreleased] line)
    cites that differs from the version the mod's manifest names at HEAD. A name that is no mod
    at HEAD is not a citation."""
    found = []
    for line in changelog_lines_added(base):
        for group in CITATION_GROUP.findall(line):
            for item in group.split(","):
                match = CITATION.match(item.strip())
                if not match:
                    continue
                mod, cited = match.groups()
                named = version_at("HEAD", mod)
                if isinstance(named, tuple) and tuple(map(int, cited.split("."))) != named:
                    manifest_version = ".".join(map(str, named))
                    found.append("%s: a changelog entry cites %s %s, but its manifest names %s: %s"
                                 % (mod, mod, cited, manifest_version, line[:80]))
    return found


def problems(base):
    """One line per mod whose code changed without its version moving up, unless the code is what
    the newest release HEAD contains shipped under that version, then one per changelog citation
    that names another version than the mod's manifest (citation_problems). A mod the change
    deletes whole passes, since nothing of it ships."""
    merge_base = _git("merge-base", base, "HEAD").strip()
    found = []
    release = False
    for mod in changed_mods(base):
        before, after = version_at(merge_base, mod), version_at("HEAD", mod)
        if before is None or before == "unreadable":
            continue
        if after is None and not _exists_at_head(mod):
            continue
        if after is None or after == "unreadable":
            found.append("%s: its manifest names no x.y.z version" % mod)
            continue
        if after <= before and release is False:
            release = last_release()
        if after <= before and not is_shipped(mod, after, release):
            found.append("%s: its code changed, so raise its version above %s in .claude-plugin/plugin.json"
                         % (mod, ".".join(map(str, before))))
    return found + citation_problems(base)


def main(argv):
    # argparse keeps an option away from git, whose own --help opens a browser on Windows.
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("base", metavar="base-ref", help="the ref the change merges into, e.g. origin/develop")
    found = problems(parser.parse_args(argv).base)
    for line in found:
        print("::error::" + line)
    if not found:
        print("Every mod whose code changed names a higher version, and every changelog entry "
              "the change adds cites the version its mod names.")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
