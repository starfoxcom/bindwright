"""Fails a change that edits a mod's code without raising the version its manifest names.

    python tools/mod_version_check.py <base ref>

A mod is a folder under _core/global-template/mods/. Its code is every file in it except its tests
(anything in a tests/ or test-helper/ folder, and any *.test.* or *.spec.* file) and Markdown.
For each mod whose code differs between the merge base of <base ref> and HEAD,
.claude-plugin/plugin.json at HEAD must name an x.y.z version higher than the base's. A mod the
base does not have passes, and so does one the change deletes.
Standard library, Python 3.8+.
"""

import json
import re
import subprocess
import sys

MODS = "_core/global-template/mods"
VERSION = re.compile(r"(\d+)\.(\d+)\.(\d+)")
TEST_FOLDERS = {"tests", "test-helper"}
TEST_FILE = re.compile(r"\.(test|spec)\.[^.]+$")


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


def problems(base):
    """One line per mod whose code changed without its version moving up, unless the code is what
    the newest release HEAD contains shipped under that version. A mod the change deletes whole
    passes, since nothing of it ships."""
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
    return found


def main(argv):
    if len(argv) != 1:
        print("Usage: python tools/mod_version_check.py <base ref>", file=sys.stderr)
        return 2
    found = problems(argv[0])
    for line in found:
        print("::error::" + line)
    if not found:
        print("Every mod whose code changed names a higher version.")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
