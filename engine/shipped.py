# Python twin of shipped.js: the template texts the updated branch's bind record names, for an
# update on a branch whose own record trails its files. Standard library only, Python 3.8+.

import json
import subprocess

from releases import SEMVER, version_key

UPDATED_BRANCH = "refs/remotes/origin/develop"
RECORD = ".bindwright/pristine.json"


def _branch_record(root):
    """See branchRecord in shipped.js: the bind record on that branch, or None."""
    try:
        # cat-file prints the blob as stored: no filter or text conversion of the repo's runs.
        run = subprocess.run(["git", "-C", root, "cat-file", "blob", "%s:./%s" % (UPDATED_BRANCH, RECORD)],
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        record = json.loads(run.stdout.decode("utf-8")) if run.returncode == 0 else None
    except (OSError, ValueError):
        return None
    return record if isinstance(record, dict) and isinstance(record.get("files"), dict) else None


def _is_between(record, own, today):
    """See isBetween in shipped.js: a later release than `own`'s and not one after `today`."""
    versions = [str(v).lstrip("v") for v in (own.get("version"), record.get("version"), today)]
    if not all(SEMVER.fullmatch(v) for v in versions):
        return False
    start, at, end = map(version_key, versions)
    return start < at <= end


def shipped_bases(root, own, paths, read, version):
    """See shippedBases in shipped.js: the base of each file whose copy equals a text that record names."""
    record = _branch_record(root)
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
