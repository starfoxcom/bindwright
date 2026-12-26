"""Keeps the mods setup installed in ~/.claude/mods/ current with the plugin's copies: the install record
of each mod, how its installed files differ from the shipped ones, and the update that keeps the user's
edits. Standard library, Python 3.8+."""

import json
import os
import posixpath
import shutil

from apply import _is_link
from home_files import HomeError, _atomic_write, _claude, _is_str_list, _is_str_map, _json_field, _style_fingerprint
from releases import SEMVER, version_key


# The install record a mod keeps beside its installed files: per file, the SHA-256 of the shipped text last
# written there, or for an edit kept, of the shipped text last set beside it as .new.
MOD_RECORD = ".bindwright-installed.json"
# A mod's own list of the paths that hold the user's entries (its user-files.json): with no record to tell an
# edit from an older copy, these are kept and the shipped text goes beside them as .new.
MOD_USER_FILES = "user-files.json"
# A mod's hook manifest: its "modules" list, relative to the hooks folder, names the entry modules Claude Code
# loads. A session that watches only those entry modules reloads the mod when their bytes change.
MOD_HOOKS = "hooks/hooks.json"
# The entry modules an update still owes a reload, written before it changes a file and removed once they are
# rewritten: an update stopped part-way leaves it, so the mod reads as older and the next update rewrites them.
MOD_RELOAD = ".bindwright-reload.json"
UTF8_BOM = b"\xef\xbb\xbf"


def _check_mod_folder(folder):
    if not os.path.isfile(os.path.join(folder, ".claude-plugin", "plugin.json")):
        raise HomeError("Not a mod folder (no .claude-plugin/plugin.json): " + folder)


def _mod_target(home, folder):
    name = os.path.basename(os.path.normpath(folder))
    return os.path.normpath(os.path.join(_claude(home), "mods", name))


def _shipped_files(folder):
    """Every file of a mod folder as a forward-slash path, except node_modules and the install record."""
    found = []
    for root, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if d != "node_modules"]
        found += [os.path.relpath(os.path.join(root, f), folder).replace(os.sep, "/") for f in files]
    return sorted(rel for rel in found if rel != MOD_RECORD)


def _shipped_hashes(folder):
    return {rel: _style_fingerprint(os.path.join(folder, rel)) for rel in _shipped_files(folder)}


def _user_paths(folder):
    file = os.path.join(folder, MOD_USER_FILES)
    if not os.path.isfile(file):
        return set()
    return set(_json_field(file, "paths", _is_str_list, 'Not a list of user paths ({"paths": [...]})'))


def _record_of(target):
    """The install record of the installed mod at `target`, or None when it has none."""
    file = os.path.join(target, MOD_RECORD)
    if not os.path.isfile(file):
        return None
    return _json_field(file, "sha256", _is_record, 'Not an install record ({"sha256": {...}})')


def _is_record(value):
    """Hashes keyed by plain relative paths: a key never reaches outside the mod folder."""
    return _is_str_map(value) and all(_is_inside_rel(rel) for rel in value)


def _is_inside_rel(rel):
    return "\\" not in rel and ":" not in rel and all(part not in ("", ".", "..") for part in rel.split("/"))


def _save_record(target, hashes):
    _atomic_write(os.path.join(target, MOD_RECORD), json.dumps({"sha256": hashes}, indent=2) + "\n")


def _file_label(folder, target, rel, record, is_user):
    """How one shipped file differs from its installed copy, or None when they match."""
    installed = os.path.join(target, rel)
    if not os.path.isfile(installed):
        return "add"
    installed_hash = _style_fingerprint(installed)
    shipped_hash = _style_fingerprint(os.path.join(folder, rel))
    if installed_hash == shipped_hash:
        return None
    # Without a record nothing tells an edit from an older copy: a user file is kept, any other is replaced.
    if record is None:
        return "edited" if is_user else "replace"
    if record.get(rel) == installed_hash:
        return "replace"
    # The record holds the shipped text last offered: an edit with nothing newer shipped since is left alone.
    if record.get(rel) == shipped_hash:
        return None
    return "edited"


def _dropped_label(target, rel, record):
    """A recorded file the mod no longer ships: removed while it is as installed, else kept as the user's edit."""
    installed = os.path.join(target, rel)
    if not os.path.isfile(installed):
        return None
    return "remove" if _style_fingerprint(installed) == record[rel] else "edited"


def _differences(folder, target, record):
    """Each file that differs from the shipped mod, labelled add, replace, edited or remove."""
    shipped = set(_shipped_files(folder))
    user = _user_paths(folder)
    files = {}
    for rel in sorted(shipped):
        label = _file_label(folder, target, rel, record, rel in user)
        if label:
            files[rel] = label
    for rel in (record or {}):
        if rel not in shipped:
            label = _dropped_label(target, rel, record)
            if label:
                files[rel] = label
    return files


def _state(record, files, hashes):
    # A copy with no record stays unrecorded even when it matches, so --adopt still writes its record.
    if record is None:
        return "unrecorded"
    if "edited" in files.values():
        return "edited"
    # Every update ends with the record at the shipped hashes, so any other record is from one stopped part-way.
    return "older" if files or record != hashes else "current"


def _version_of(folder):
    """The `version` a mod folder's manifest names, or None when it names none or cannot be read."""
    try:
        with open(os.path.join(folder, ".claude-plugin", "plugin.json"), encoding="utf-8") as fh:
            version = json.load(fh).get("version")
    except (OSError, ValueError, AttributeError):
        return None
    return version if isinstance(version, str) else None


def _is_newer(installed, shipped):
    """True when both versions are plain X.Y.Z and the installed one is the higher."""
    if not all(isinstance(v, str) and SEMVER.fullmatch(v) for v in (installed, shipped)):
        return False
    return version_key(installed) > version_key(shipped)


def _holds_shipped(versions, record, files, hashes):
    """True when the installed copy names the shipped version, lacks no shipped file, and its record holds every
    shipped text, so an update has nothing to bring. Two things may still differ: a user's edit whose shipped text was
    offered already, and files the mod no longer ships, which wait for the next version."""
    is_same = versions["version"] is not None and versions["version"] == versions["shipped_version"]
    return is_same and not files.keys() & hashes.keys() and hashes.items() <= record.items()


def mod_status(home, folder):
    """The installed copy's state and differing files, with its version and the shipped one's. A whole copy, one
    with its install record and no update stopped part-way, whose version is higher than the shipped one's reads
    as newer, with no files, so an update never takes it back. A copy that may be half-written reads by its files,
    since its manifest can name a version the rest of it never reached. A whole copy at the shipped version reads as
    current when no shipped file is missing or new, whatever files the mod no longer ships sit beside them."""
    _check_mod_folder(folder)
    target = _mod_target(home, folder)
    versions = {"version": None, "shipped_version": _version_of(folder)}
    if not os.path.lexists(target):
        return dict(versions, installed=target, state="missing", files={})
    if _is_link(os.lstat(target)):
        return dict(versions, installed=target, state="linked", files={})
    versions["version"] = _version_of(target)
    record = _record_of(target)
    is_whole = record is not None and not _has_pending_reload(target)
    if is_whole and _is_newer(versions["version"], versions["shipped_version"]):
        return dict(versions, installed=target, state="newer", files={})
    files = _differences(folder, target, record)
    hashes = _shipped_hashes(folder)
    if is_whole and _holds_shipped(versions, record, files, hashes):
        return dict(versions, installed=target, state="current", files={})
    state = _state(record, files, hashes)
    if state == "current" and _has_pending_reload(target):
        state = "older"
    return dict(versions, installed=target, state=state, files=files)


def _copy_atomic(source, target):
    """Copies a file byte for byte under a temporary name, then renames it into place."""
    os.makedirs(os.path.dirname(target), exist_ok=True)
    shutil.copyfile(source, target + ".tmp")
    os.replace(target + ".tmp", target)


def _apply(folder, target, files, final, progress):
    """Writes, removes and sets aside the files `files` lists; returns the updated, kept and removed paths.

    `progress` is the record as it stands, or None for an adopted copy: it takes each file's `final` entry and is
    saved after every change, so an update stopped part-way leaves a record that is true for each file."""
    updated, kept, removed = [], [], []
    for rel, label in files.items():
        source, installed = os.path.join(folder, rel), os.path.join(target, rel)
        if label in ("add", "replace"):
            _copy_atomic(source, installed)
            updated.append(rel)
        elif label == "remove":
            os.remove(installed)
            removed.append(rel)
        elif label == "edited" and rel in final:
            _copy_atomic(source, installed + ".new")
            kept.append(rel)
        else:
            continue
        if progress is not None:
            _set_entry(progress, rel, final)
            _save_record(target, progress)
    return updated, kept, removed


def _set_entry(record, rel, final):
    if rel in final:
        record[rel] = final[rel]
    else:
        record.pop(rel, None)


def _entry_modules(folder):
    """The entry modules a mod folder's hooks.json names, as paths inside the folder; none when it is unreadable."""
    try:
        with open(os.path.join(folder, MOD_HOOKS), encoding="utf-8") as fh:
            modules = json.load(fh).get("modules")
    except (OSError, ValueError, AttributeError):
        return []
    if not _is_str_list(modules):
        return []
    entries = (posixpath.normpath(posixpath.join(posixpath.dirname(MOD_HOOKS), module)) for module in modules)
    return [rel for rel in entries if _is_inside_rel(rel)]


def _has_pending_reload(target):
    return os.path.lexists(os.path.join(target, MOD_RELOAD))


def _pending_reload(target):
    """The entry modules an update stopped part-way still owes a reload; none when it left no readable list."""
    try:
        with open(os.path.join(target, MOD_RELOAD), encoding="utf-8") as fh:
            entries = json.load(fh)
    except (OSError, ValueError):
        return []
    return [rel for rel in entries if _is_inside_rel(rel)] if _is_str_list(entries) else []


def _is_plain_file(path):
    return os.path.isfile(path) and not os.path.islink(path)


def _flip_line_endings(path):
    """Changes a file's bytes but not its fingerprint, which ignores CRLF and a BOM: CRLF becomes LF, else LF
    becomes CRLF, and a file with no line break gains or loses its BOM. Code reads the same either way."""
    with open(path, "rb") as fh:
        data = fh.read()
    if b"\r\n" in data:
        data = data.replace(b"\r\n", b"\n")
    elif b"\n" in data:
        data = data.replace(b"\n", b"\r\n")
    else:
        data = data[len(UTF8_BOM):] if data.startswith(UTF8_BOM) else UTF8_BOM + data
    tmp = path + ".tmp"
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, path)
    except OSError:
        if os.path.isfile(tmp):
            os.remove(tmp)
        raise


def _reload_entries(target, entries, updated):
    """Rewrites each entry module the update did not write; returns those it could not. A failure leaves the
    finished update as it is, and a session then takes the change at its next start."""
    failed = []
    for rel in entries:
        path = os.path.join(target, rel)
        if rel in updated or not _is_plain_file(path):
            continue
        try:
            _flip_line_endings(path)
        except OSError:
            failed.append(rel)
    return failed


def _entries_last(files, entries):
    """The files to apply with the entry modules last, so a session that reloads on an entry's change loads
    the other files already updated."""
    return dict(sorted(files.items(), key=lambda item: item[0] in entries))


def update_mod(home, folder, adopt=False):
    """Brings an installed mod up to the shipped one. The status is the one found before the update."""
    status = mod_status(home, folder)
    state = status["state"]
    if state in ("missing", "linked", "current", "newer") or (state == "unrecorded" and not adopt):
        return dict(status, updated=[], kept=[], removed=[], not_reloaded=[])
    target = status["installed"]
    # After the update each shipped file is recorded at its shipped text, which for an edit kept is the text set
    # beside it; a dropped file the user edited stays on disk and leaves the record.
    hashes = _shipped_hashes(folder)
    record = _record_of(target)
    # A session may watch only the entry modules it loaded: changing their bytes reloads the mod whatever else
    # changed. An update that only sets .new copies beside the user's edits changes no code and owes none.
    watched = sorted(set(_entry_modules(target)) | set(_pending_reload(target)))
    files = _entries_last(status["files"], set(watched) | set(_entry_modules(folder)))
    is_reload_owed = (_has_pending_reload(target) or not files
                      or any(label != "edited" for label in files.values()))
    if is_reload_owed:
        _atomic_write(os.path.join(target, MOD_RELOAD), json.dumps(watched) + "\n")
    # An adopted copy gets its record only at the end, so one stopped part-way is still unrecorded and adopted again.
    updated, kept, removed = _apply(folder, target, files, hashes, None if record is None else dict(record))
    _save_record(target, hashes)
    not_reloaded = _reload_entries(target, watched, updated) if is_reload_owed else []
    if is_reload_owed:
        os.remove(os.path.join(target, MOD_RELOAD))
    return dict(status, updated=updated, kept=kept, removed=removed, not_reloaded=not_reloaded)
