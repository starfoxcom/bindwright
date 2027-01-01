# Python twin of shipped.js: the template texts the updated branch's bind record names, for an
# update on a branch whose own record trails its files. Standard library only, Python 3.8+.

import json
import subprocess

from releases import SEMVER, version_key
from setupcode import MAX_DEPTH, _depth, _not_json

UPDATED_BRANCH = "refs/remotes/origin/develop"
RECORD = ".bindwright/pristine.json"
MAX_BYTES = 64 * 1024 * 1024


def text_at(root, rev, path):
    """See textAt in shipped.js: the text of a file in the commit `rev` names, or None."""
    try:
        # cat-file prints the blob as stored: no filter or text conversion of the repo's runs.
        run = subprocess.run(["git", "-C", root, "cat-file", "blob", "%s:./%s" % (rev, path)],
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if run.returncode != 0 or len(run.stdout) > MAX_BYTES:
            return None
        return run.stdout.decode("utf-8")
    except (OSError, ValueError):
        return None


def record_at(root, rev):
    """See recordAt in shipped.js: the bind record in the commit `rev` names, or None."""
    text = text_at(root, rev, RECORD)
    if text is None:
        return None
    try:
        if _depth(text) > MAX_DEPTH:
            return None
        # parse_int=float reads a number of any length, as JSON.parse does.
        record = json.loads(text, parse_constant=_not_json, parse_int=float)
    except ValueError:
        return None
    return record if isinstance(record, dict) and isinstance(record.get("files"), dict) else None


def _is_between(record, own, today):
    """See isBetween in shipped.js: a later release than `own`'s and not one after `today`."""
    versions = [own.get("version"), record.get("version"), today]
    if not all(isinstance(v, str) for v in versions):
        return False
    versions = [v.lstrip("v") for v in versions]
    if not all(SEMVER.fullmatch(v) for v in versions):
        return False
    start, at, end = map(version_key, versions)
    return start < at <= end


def shipped_bases(root, own, paths, read, version):
    """See shippedBases in shipped.js: the base of each file whose copy equals a text that record names."""
    record = record_at(root, UPDATED_BRANCH)
    if record is None or not _is_between(record, own, version):
        return {}
    sources = [s for s in (record["files"], record.get("held")) if isinstance(s, dict)]
    bases = {}
    for path in paths:
        texts = [source[path] for source in sources if path in source]
        if not texts:
            continue
        ours = read(path)
        if ours is not None and ours in texts:
            bases[path] = ours
    return bases
