"""Brings the hook copies setup installed into ~/.claude/hooks to the Python helper's text, the twin of
refreshHooks in helper/hooks/follow.mjs. A copy is refreshed only while it still holds the text the
record names or the helper's own text, so a file the user edited stays whole and is reported.
Standard library, Python 3.8+.
"""

import errno
import hashlib
import json
import os
import re
import secrets
import time

from apply import _is_link

# A hook file, or one module in its package folder; no segment starts with a dot.
HOOK_PATH = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)?\.py")
# Rename errors Windows gives while another process has the target open: worth a short retry.
BUSY_ERRNOS = {errno.EPERM, errno.EBUSY, errno.EACCES}
RENAME_TRIES = 20
RENAME_PAUSE_SECONDS = 0.025


def _is_linked(path):
    """Whether `path` is a symbolic link or a Windows junction, which os.path.islink does not report."""
    return os.path.lexists(path) and _is_link(os.lstat(path))


def first_line(error):
    return str(error).split("\n")[0]


def refresh_hooks(helper_home, rename=os.replace):
    """Brings each hook that home.py recorded in ~/.bindwright/hooks.json to the helper's copy, the hook and
    its package folder together, only when every file of it is ours. A hook with a file the user edited or
    added stays whole and is listed in `kept`. Returns {"refreshed": [...], "kept": [...]}, with "error" set
    to the first failure's first line when a hook or the record could not be written; the other hooks still
    run. `rename` is the swap itself, replaced only by tests. Callers hold the install lock."""
    paths = _paths(helper_home)
    files = _read_record(paths["record"])
    out = {"refreshed": [], "kept": []}
    if not files or _is_linked(paths["hooks"]):
        return out
    ctx = {
        "files": files, "hooks": paths["hooks"], "sources": paths["sources"], "rename": rename,
        "recorded": [rel for rel in files if HOOK_PATH.fullmatch(rel)],
    }
    changed = _refresh_each(ctx, out)
    if changed:
        try:
            _write_file_atomic(paths["record"], _record_bytes(files))
        except OSError as error:
            out.setdefault("error", first_line(error))
    return out


def _paths(helper_home):
    """The hooks folder of the home the helper home sits in, the record beside the helper, and the hook
    text the helper ships."""
    bindwright_home = os.path.dirname(helper_home)
    return {
        "hooks": os.path.join(os.path.dirname(bindwright_home), ".claude", "hooks"),
        "record": os.path.join(bindwright_home, "hooks.json"),
        "sources": os.path.join(helper_home, "python", "bindwright", "_core", "global-template", "hooks"),
    }


def _read_record(path):
    """The hook files the record lists, by path under the hooks folder; empty without a usable record."""
    try:
        with open(path, encoding="utf-8") as fh:
            record = json.load(fh)
    except (OSError, ValueError):
        return {}
    files = record.get("files") if isinstance(record, dict) else None
    return files if isinstance(files, dict) else {}


def _record_bytes(files):
    return (json.dumps({"schema": 1, "files": files}, indent=2, sort_keys=True) + "\n").encode("utf-8")


def _refresh_each(ctx, out):
    """Refreshes each recorded hook that has a copy in the hooks folder. Returns True when the record moved."""
    changed = False
    for hook in ctx["recorded"]:
        if "/" in hook or not os.path.exists(_join_rel(ctx["hooks"], hook)):
            continue
        try:
            outcome = _refresh_unit(hook, ctx)
        except OSError as error:
            out.setdefault("error", first_line(error))
            continue
        if outcome.get("kept"):
            out["kept"].append(hook)
        if outcome.get("refreshed"):
            out["refreshed"].append(hook)
        changed = changed or bool(outcome.get("changed"))
    return changed


def _refresh_unit(hook, ctx):
    """One recorded hook's refresh: {"kept": True} when a file of it is not ours, {"refreshed": ..., "changed":
    ...} after a swap, and {} when the helper does not ship the hook or a file of it is a link."""
    shipped = _shipped_unit(ctx["sources"], hook)
    if shipped is None:
        return {}
    package = _package_of(hook)
    hooks = ctx["hooks"]
    links = [hook, package] + [rel for rel, _ in shipped]
    if any(_is_linked(_join_rel(hooks, rel)) for rel in links):
        return {}
    target = {rel: _sha256(text.encode("utf-8")) for rel, text in shipped}
    files = ctx["files"]
    unit = [rel for rel in ctx["recorded"] if rel == hook or rel.startswith(package + "/")]
    names = unit + [rel for rel in target if rel not in unit]
    if not all(_is_ours(rel, unit, files, target, hooks) for rel in names):
        return {"kept": True}
    stale = [(rel, text) for rel, text in shipped if _digest_on_disk(_join_rel(hooks, rel)) != target[rel]]
    if stale:
        _write_unit([(_join_rel(hooks, rel), text.encode("utf-8")) for rel, text in stale], ctx["rename"])
    changed = False
    for rel in unit:
        if rel not in target:
            del files[rel]
            changed = True
    for rel, sha in target.items():
        if files.get(rel) != sha:
            files[rel] = sha
            changed = True
    return {"refreshed": bool(stale), "changed": changed}


def _is_ours(rel, unit, files, target, hooks):
    """A recorded file is ours while it holds the recorded text or the helper's. A file the helper ships that
    the record lacks is ours only while it is missing or holds the helper's text."""
    disk = _digest_on_disk(_join_rel(hooks, rel))
    if rel in unit:
        return disk is not None and disk in (files[rel], target.get(rel))
    return disk is None or disk == target.get(rel)


def _package_of(hook):
    """The folder of modules a hook loads beside it: `no-ai-attribution.py` becomes `no_ai_attribution`."""
    return hook[:-3].replace("-", "_")


def _shipped_unit(sources, hook):
    """One hook as the helper ships it, (path, LF text) pairs: the hook, then every module of its package
    folder. None when the helper does not ship the hook."""
    if not os.path.exists(os.path.join(sources, hook)):
        return None
    package = _package_of(hook)
    rels = [hook]
    folder = os.path.join(sources, package)
    if os.path.exists(folder):
        names = ["%s/%s" % (package, name) for name in sorted(os.listdir(folder))]
        rels += [rel for rel in names if HOOK_PATH.fullmatch(rel)]
    return [(rel, _read_lf(_join_rel(sources, rel))) for rel in rels]


def _read_lf(path):
    """The file's text as the helper ships it: UTF-8, with CRLF turned into LF."""
    with open(path, "rb") as fh:
        return fh.read().decode("utf-8", "replace").replace("\r\n", "\n")


def _join_rel(root, rel):
    return os.path.join(root, *rel.split("/"))


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


def _read_or_none(path):
    if not os.path.exists(path):
        return None
    with open(path, "rb") as fh:
        return fh.read()


def _digest_on_disk(path):
    data = _read_or_none(path)
    return None if data is None else _sha256(data)


def _write_unit(pairs, rename):
    """Writes a hook's files, (path, bytes) pairs: each new text goes to a temporary file first, then each is
    swapped in. When a swap fails, the files already swapped get their old bytes back, or are removed when
    they are new, before the error is raised, so the hook is left on its old set. A restore that fails too
    leaves the new text, which the next refresh counts as ours and finishes."""
    old = [_read_or_none(path) for path, _ in pairs]
    temps = []
    try:
        for path, data in pairs:
            temps.append(_write_temp(path, data))
    except OSError:
        for temp in temps:
            _remove_quietly(temp)
        raise
    swapped = 0
    try:
        while swapped < len(pairs):
            _swap_in(temps[swapped], pairs[swapped][0], rename)
            swapped += 1
    except OSError:
        for temp in temps[swapped + 1:]:
            _remove_quietly(temp)
        _restore(pairs[:swapped], old[:swapped])
        raise


def _restore(pairs, old):
    for (path, _), data in zip(pairs, old):
        try:
            if data is None:
                os.remove(path)
            else:
                _write_file_atomic(path, data)
        except OSError:
            pass  # Kept new: the next refresh finishes this hook.


def _write_temp(path, data):
    """Writes `data` to a temporary file of its own beside `path` and returns its path; removes it on failure."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = "%s.%d.%s.tmp" % (path, os.getpid(), secrets.token_hex(4))
    try:
        with open(temp, "wb") as fh:
            fh.write(data)
    except OSError:
        _remove_quietly(temp)
        raise
    return temp


def _swap_in(temp, path, rename):
    """Swaps the temporary file in as `path`. A swap refused while the file is busy is tried again; any other
    failure, or a busy file that stays busy, removes `temp` and raises."""
    for attempt in range(1, RENAME_TRIES + 1):
        try:
            rename(temp, path)
            return
        except OSError as error:
            if error.errno not in BUSY_ERRNOS or attempt == RENAME_TRIES:
                _remove_quietly(temp)
                raise
            time.sleep(RENAME_PAUSE_SECONDS)


def _write_file_atomic(path, data):
    """Writes `data` to `path` whole, through a temporary file beside it."""
    _swap_in(_write_temp(path, data), path, os.replace)


def _remove_quietly(path):
    try:
        os.remove(path)
    except OSError:
        pass
