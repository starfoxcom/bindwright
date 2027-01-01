# Python twin of update.js: /bindwright:update's three-way merge of each repo
# file against the last bind's render. Standard library only, Python 3.8+.

import errno
import json
import os
import re
import shutil
import subprocess
import tempfile

from apply import _code_units, _safe, refuse_links
from keep import OWNED, is_owned, kept_sections, owned_patterns, settle_kept_clashes
from missing import missing_report, stale_report, unlinked_report
from model import expand_answers
from moved import settle_moved_clashes
from propose import parse_plain_object
from shipped import record_at, shipped_bases, text_at

STAGING = ".bindwright/incoming/"
ANSWERS = ".bindwright/project.json"
PRISTINE = ".bindwright/pristine.json"
BEFORE = "bindwright-pristine-before.json"  # in git's folder: the last update's bases; see update.js
AFTER = "bindwright-pristine-after.json"  # and the one it wrote, which the live-check hook reads
DONE = "bindwright-pristine-after.done"  # the ignored paths AFTER describes; see update.js
SETTLED = ["added", "updated", "merged"]

# What can happen to a file; update.js explains each one.
OUTCOMES = [
    "updated", "merged", "added", "staged", "unchanged", "conflict", "owned", "deleted", "removed", "removed_edited",
]

# Files the templates moved, old path to new; update.js explains the move.
RENAMES = {
    ".claude/skills/session-close/SKILL.md": ".claude/skills/close-session/SKILL.md",
    ".claude/skills/session-start/SKILL.md": ".claude/skills/start-session/SKILL.md",
}


def repo_files(rendered):
    out = {}
    for dest, text in rendered.items():
        if dest.startswith(STAGING):
            out[dest[len(STAGING):]] = text
        elif not dest.startswith(".bindwright/"):
            out[dest] = text
    return out


def _keeps_sections(ours, merged, path):
    lines = ours.split("\n")
    return all("\n".join(lines[first - 1:last]) in merged for first, last in kept_sections(ours, path))


def _decide(path, ours, base, theirs, merge):
    if theirs is None:
        if ours is None:
            return ("deleted",)
        return ("removed",) if ours == base else ("removed_edited",)
    if base is None:
        if ours is None:
            return ("added", theirs)
        return ("unchanged",) if ours == theirs else ("staged", theirs)
    if ours is None:
        return ("deleted",)
    if ours == theirs or base == theirs:
        return ("unchanged",)
    if ours == base:
        return ("updated", theirs)
    text, conflicts = merge(ours, base, theirs)
    # Prose only: in settings or code, the templates' lines may set again what the section sets.
    if path.endswith(".md"):
        texts = (ours, base, theirs)
        kept = settle_kept_clashes((text, conflicts), MERGE_LABELS, texts)
        text, conflicts = settle_moved_clashes(kept, MERGE_LABELS, texts)
    # Git's line merge cannot place a key the repo moved; a key-by-key merge can.
    if conflicts and path.endswith(".json"):
        merged = _merge_json(ours, base, theirs)
        if merged is not None and _keeps_sections(ours, merged, path):
            return ("merged", merged)
    if conflicts or not _keeps_sections(ours, text, path):
        return ("conflict", text)
    return ("merged", text)


def _with_moved_bases(pristine, theirs_all, read_repo, owned):
    """See withMovedBases in update.js: the base of a file already at its new path, under that path."""
    files = dict(pristine["files"])
    for old, new in RENAMES.items():
        recorded = new in theirs_all and old not in theirs_all and old in files and new not in files
        if not recorded or is_owned(old, owned) or is_owned(new, owned):
            continue
        if read_repo(old) is None and read_repo(new) is not None:
            files[new] = files.pop(old)
    return {**pristine, "files": files}


def _moves_for(theirs_all, pristine, read_repo, owned):
    """The renames this update carries out, new path to old; see movesFor in update.js."""
    moves = {}
    for old, new in RENAMES.items():
        due = new in theirs_all and old not in theirs_all and old in pristine["files"] and new not in pristine["files"]
        if due and not is_owned(old, owned) and not is_owned(new, owned) and read_repo(new) is None:
            moves[new] = old
    return moves


def _owned_old_path(path, pristine, owned, read_repo):
    """The old path a renamed file is owned through; see ownedOldPath in update.js."""
    return next((o for o, n in RENAMES.items() if n == path and is_owned(o, owned)
                 and (o in pristine["files"] or read_repo(o) is not None) and read_repo(path) is None), None)


def _has_landed(ours, base, held, merge):
    """Whether the repo's copy holds every change from the base to the held text; see hasLanded in update.js."""
    if ours == held:
        return True
    if ours is None or not isinstance(base, str):
        return False
    text, conflicts = merge(ours, base, held)
    return not conflicts and text == ours


def _with_landed_bases(pristine, read_repo, owned, merge):
    """See withLandedBases in update.js: the record with landed texts as bases."""
    landed = {}
    held = pristine.get("held")
    for path, text in (held.items() if isinstance(held, dict) else ()):
        if not isinstance(text, str) or is_owned(path, owned):
            continue
        if _has_landed(read_repo(path), pristine["files"].get(path), text, merge):
            landed[path] = text
    record = {key: value for key, value in pristine.items() if key != "held"}
    return {**record, "files": {**pristine["files"], **landed}}


def plan_update(rendered, pristine, read_repo, owned, merge, version):
    theirs_all = repo_files(rendered)
    paths = sorted(set(pristine["files"]) | set(theirs_all), key=_code_units)
    result = {o: [] for o in OUTCOMES}
    result.update({"write": [], "stage": [], "renamed": [], "remove": [], "owned_changed": [], "priors": {}})
    files = {}
    moves = _moves_for(theirs_all, pristine, read_repo, owned)
    moved_from = set(moves.values())
    for path in paths:
        if path in moved_from:
            continue
        old = moves.get(path)
        theirs = theirs_all.get(path)
        owned_old = _owned_old_path(path, pristine, owned, read_repo)
        if owned_old is not None or is_owned(path, owned):
            result["owned"].append(path)
            if owned_old is not None:
                if owned_old in pristine["files"]:
                    files[owned_old] = pristine["files"][owned_old]
            elif theirs is not None:
                files[path] = theirs
                # The templates changed a file the project owns: the project's copy never gets it by itself,
                # so the new text waits in the staging folder until someone settles it.
                if pristine["files"].get(path) != theirs:
                    result["owned_changed"].append(path)
                    result["stage"].append((STAGING + path, theirs))
            continue
        ours = read_repo(old or path)
        base = pristine["files"].get(old or path)
        decided = _decide(path, ours, base, theirs, merge)
        outcome = decided[0]
        result[outcome].append(path)
        if outcome in ("updated", "merged", "added"):
            result["write"].append((path, decided[1]))
            result["priors"][path] = [t for t in (base, ours) if isinstance(t, str)]
        if outcome in ("staged", "conflict"):
            result["stage"].append((STAGING + path, decided[1]))
        # A moved file the merge leaves as it was, or stages, still lands at its new path.
        if old and outcome in ("unchanged", "conflict"):
            result["write"].append((path, ours))
        if old and ours is not None:
            result["renamed"].append([old, path])
            result["remove"].append(old)
        if theirs is not None:
            files[path] = theirs
    result["pristine"] = {"version": version, "year": pristine["year"], "files": files}
    return result


MERGE_LABELS = ["this repo", "last setup or update", "today's templates"]

BOM = "\ufeff"
_ABSENT = object()  # a key a version does not have
_CLASH = object()  # a value every version changed differently
# The first indented line's indent, found after a \n only, as the JS twin finds it.
_INDENT = re.compile(r"\n([ \t]+)\S")
_MAX_INDENT = 10  # JSON.stringify uses at most 10 characters of an indent string


def _ended(text):
    """The text with a final newline, which git's line merge needs to read its last line as the
    same line on every side; an empty text stays empty."""
    return text if text == "" or text.endswith("\n") else text + "\n"


def git_merge(ours, base, theirs):
    """A three-way merge by git: its exit status is the number of conflicts. The result ends as
    the repo's copy does, with or without a final newline, conflicts included."""
    folder = tempfile.mkdtemp(prefix="bindwright-merge-")
    try:
        names = []
        for name, text in (("ours", ours), ("base", base), ("theirs", theirs)):
            names.append(os.path.join(folder, name))
            with open(names[-1], "w", encoding="utf-8", newline="") as f:
                f.write(_ended(text))
        labels = [arg for label in MERGE_LABELS for arg in ("-L", label)]
        done = subprocess.run(["git", "merge-file", "-p", "--diff3"] + labels + names, capture_output=True)
        if done.returncode < 0 or done.returncode >= 128:
            raise RuntimeError("git merge-file failed: " + done.stderr.decode("utf-8", "replace").strip())
        text = done.stdout.decode("utf-8")
        if _ended(ours) != ours and text.endswith("\n"):
            text = text[:-1]
        return text, done.returncode
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _merge_json(ours, base, theirs):
    """A key-by-key three-way merge of three JSON objects; None on a clash or a text that is not one."""
    parsed = [_parse_object(text) for text in (ours, base, theirs)]
    if any(part is None for part in parsed):
        return None
    merged = _merge_value(*parsed)
    if merged is _CLASH:
        return None
    indent = _indent_of(ours)
    if len(indent) > _MAX_INDENT:
        return None
    body = json.dumps(merged, indent=indent, ensure_ascii=False)
    return (BOM if ours.startswith(BOM) else "") + body + ("\n" if ours.endswith("\n") else "")


def _parse_object(text):
    """The object of a text the twins both read and reprint alike (propose.py holds those
    rules), with no key repeated."""
    plain = text[1:] if text.startswith(BOM) else text
    value = parse_plain_object(plain)
    if value is None:
        return None
    try:
        json.loads(plain, object_pairs_hook=_unique_keys)
    except ValueError:
        return None
    return value


def _unique_keys(pairs):
    """An object with no key repeated: json.loads keeps only the last copy, so the reprint would
    drop the others."""
    keys = [key for key, _ in pairs]
    if len(set(keys)) != len(keys):
        raise ValueError("a repeated key")
    return dict(pairs)


def _indent_of(text):
    match = _INDENT.search(text)
    return match.group(1) if match else "  "


def _merge_value(o, b, t):
    """Objects merge key by key first, so the repo's key order holds even where it changed nothing else."""
    if isinstance(o, dict) and isinstance(b, dict) and isinstance(t, dict):
        return _merge_object(o, b, t)
    if _same(o, t):
        return o
    if _same(o, b):
        return t
    if _same(t, b):
        return o
    return _CLASH


def _merge_object(o, b, t):
    merged = {}
    for key in list(o) + [key for key in t if key not in o]:
        value = _merge_value(o.get(key, _ABSENT), b.get(key, _ABSENT), t.get(key, _ABSENT))
        if value is _CLASH:
            return _CLASH
        if value is not _ABSENT:
            merged[key] = value
    return merged


def _same(a, b):
    """Deep equality: objects regardless of key order, arrays in order, and true apart from 1."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[key], b[key]) for key in a)
    return a == b


def _unreadable_reason(path, err):
    # Windows opens a folder for reading as a permission error, so a folder is told apart by its path.
    if isinstance(err, IsADirectoryError) or (os.name == "nt" and os.path.isdir(path)):
        return "it is a folder"
    if isinstance(err, NotADirectoryError):
        return "a folder above it is a file"
    if isinstance(err, PermissionError):
        return "permission denied"
    return errno.errorcode.get(err.errno, "unknown error")


def _file_above(path):
    above = os.path.dirname(path)
    while above != os.path.dirname(above):
        if os.path.isfile(above):
            return True
        above = os.path.dirname(above)
    return False


def read_state(path, file):
    """The bytes of a file, or None when it is missing. Any other failure to read
    it is refused with the file's name and the reason, as readState in update.js."""
    try:
        with open(path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        # Windows reports a path under a file as missing, so a missing file with a file above it is unreadable.
        if not _file_above(path):
            return None
        raise ValueError("%s cannot be read (a folder above it is a file)" % file)
    except OSError as err:
        raise ValueError("%s cannot be read (%s)" % (file, _unreadable_reason(path, err)))


def _reader(root):
    def read(path):
        raw = read_state(os.path.join(root, *path.split("/")), path)
        if raw is None:
            return None
        try:
            # Only \r\n becomes \n, as in update.js: a lone \r stays.
            return raw.decode("utf-8").replace("\r\n", "\n")
        except UnicodeDecodeError:
            raise ValueError("%s is not UTF-8 text" % path)
    return read


def _put(root, path, text, exclusive=False):
    target = os.path.join(root, *path.split("/"))
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "x" if exclusive else "w", encoding="utf-8", newline="") as f:
        f.write(text)


def _put_record(root, text):
    """Saves the bind record, leaving a file that differs from it in line endings alone as it is: git
    checks it out with CRLF on Windows, and a rewrite would show as a change with an empty diff."""
    if _reader(root)(PRISTINE) != text:
        _put(root, PRISTINE, text)


def _remove_moved(target):
    """Deletes a moved file's old copy, then its folder once nothing else is in it."""
    if os.path.lexists(target):
        os.remove(target)
    try:
        os.rmdir(os.path.dirname(target))
    except OSError:
        pass  # The folder is gone or still holds the project's own files.


def run_update(root, bind_with, version, state_json):
    """See runUpdate in update.js. `bind_with(answers, year)` returns a bind."""
    read, rendered, pristine, before, plan, taken = _plan_repo(root, bind_with, version)
    # Every check before the first write, so a refusal leaves the repo as it was.
    # A staged copy that already exists is skipped, not written, so it is not checked.
    fresh, skipped = _staged_copies(root, plan["stage"])
    refuse_links(root, [path for path, _ in plan["write"]] + [PRISTINE] + fresh + plan["remove"])
    files = plan["pristine"]["files"]
    renamed_from = {new: old for old, new in RENAMES.items()}
    for path in skipped:
        # The old staged copy is unsettled, so its file keeps the old base and the next update stages it again.
        # A renamed file's base is still under its old name.
        base = path if path in pristine["files"] else renamed_from.get(path)
        if base in pristine["files"]:
            files[path] = pristine["files"][base]
        else:
            files.pop(path, None)
    # Both records are saved first, so a failure to save one stops the update before any repo write,
    # and the done mark goes before them, so AFTER is never read as the files' base before they hold it.
    record = state_json(plan["pristine"])
    settled = _settled_files(root, plan, taken, read)
    forget_local_record(root)
    for name, text in ((BEFORE, state_json(before)), (AFTER, record)):
        path = _git_file(root, name)
        if path is not None:
            with open(path, "w", encoding="utf-8", newline="") as fh:
                fh.write(text)
    _carry_out(root, plan, skipped)
    _put_record(root, record)
    _mark_local_record_done(root, settled)
    out = {o: plan[o] for o in OUTCOMES}
    out.update(renamed=plan["renamed"], owned_changed=plan["owned_changed"], skipped=skipped,
               missing=missing_report(root, _written_files(plan), repo_files(rendered)),
               unlinked=unlinked_report(root, plan["added"], repo_files(rendered), pristine["files"]),
               stale=stale_report(root, plan, repo_files(rendered), pristine["files"]))
    return out


def _plan_repo(root, bind_with, version):
    """See planRepo in update.js: the next update's plan, each file decided against its base. Writes nothing."""
    read = _reader(root)
    answers, saved = read(ANSWERS), read(PRISTINE)
    if answers is None or saved is None:
        raise ValueError("%s or %s is missing: this repo was not set up with /bindwright:setup" % (ANSWERS, PRISTINE))
    recorded = json.loads(saved)
    held = recorded.get("held")
    saved_paths = {**recorded["files"], **(held if isinstance(held, dict) else {})}
    bad = [p for p in saved_paths if not _safe(p)]
    if bad:
        raise ValueError("Refusing paths outside the repo in %s: %s" % (PRISTINE, ", ".join(bad)))
    rendered = bind_with(expand_answers(json.loads(answers)), recorded["year"])
    owned = owned_patterns(read(OWNED) or "")
    bases, taken = _with_local_bases(root, recorded, repo_files(rendered))
    moved = _with_moved_bases(bases, repo_files(rendered), read, owned)
    before = _with_shipped_bases(root, moved, repo_files(rendered), read, owned, version)
    pristine = _with_landed_bases(before, read, owned, git_merge)
    plan = plan_update(rendered, pristine, read, owned, git_merge, version)
    return read, rendered, pristine, before, plan, taken


def _repo_path(root, path):
    return os.path.join(root, *path.split("/"))


def _staged_copies(root, stage):
    """See stagedCopies in update.js: the staged copies to write, and those already held, which stay."""
    paths = [path for path, _ in stage]
    held = [path for path in paths if os.path.lexists(_repo_path(root, path))]
    fresh = [path for path in paths if path not in held]
    return fresh, [path[len(STAGING):] for path in held]


def _carry_out(root, plan, skipped):
    """See carryOut in update.js: a plan's writes, staged copies and removals."""
    for path, text in plan["write"]:
        _put(root, path, text)
    for path, text in plan["stage"]:
        if path[len(STAGING):] not in skipped:
            _put(root, path, text, exclusive=True)
    for path in plan["remove"]:
        _remove_moved(_repo_path(root, path))


def run_update_only(root, paths, bind_with, version):
    """See runUpdateOnly in update.js: only the named files are decided and written, as run_update decides them."""
    if not paths:
        raise ValueError("No paths given: name the files to update")
    _, _, _, _, plan, _ = _plan_repo(root, bind_with, version)
    chosen = _named_plan(plan, _named_files(plan, paths))
    fresh, skipped = _staged_copies(root, chosen["stage"])
    refuse_links(root, [path for path, _ in chosen["write"]] + fresh + chosen["remove"])
    _carry_out(root, chosen, skipped)
    out = {o: chosen[o] for o in OUTCOMES}
    out.update(renamed=chosen["renamed"], owned_changed=chosen["owned_changed"], skipped=skipped)
    return out


def _named_files(plan, paths):
    """See namedFiles in update.js: the plan's paths the names stand for, or a refusal naming each unknown one."""
    known = {path: path for outcome in OUTCOMES for path in plan[outcome]}
    known.update({old: new for old, new in RENAMES.items() if new in known and old not in known})
    unknown = [name for name in paths if name not in known]
    if unknown:
        raise ValueError("Not a file this update decides: %s" % ", ".join(unknown))
    return {known[name] for name in paths}


def _named_plan(plan, named):
    """See namedPlan in update.js: the plan's entries for the named files only."""
    renamed = [pair for pair in plan["renamed"] if pair[1] in named]
    chosen = {o: [path for path in plan[o] if path in named] for o in OUTCOMES}
    chosen.update(
        write=[pair for pair in plan["write"] if pair[0] in named],
        stage=[pair for pair in plan["stage"] if pair[0][len(STAGING):] in named],
        renamed=renamed,
        remove=[old for old, _ in renamed],
        owned_changed=[path for path in plan["owned_changed"] if path in named],
    )
    return chosen


def _settled_files(root, plan, taken, read):
    """See settledFiles in update.js: the git-ignored files this update settled."""
    vouched = [p for p in plan["unchanged"] if p in taken or read(p) == plan["pristine"]["files"][p]]
    return _git_ignored(root, [path for outcome in SETTLED for path in plan[outcome]] + vouched)


def _written_files(plan):
    """The files this update wrote with a new text, as (path, new text, priors) triples; the priors
    are the base the update decided the file against and the repo's copy before it.
    """
    written = dict(plan["write"])
    paths = [path for outcome in ("added", "merged", "updated") for path in plan[outcome]]
    return [(path, written[path], plan["priors"][path]) for path in paths]


def _record_of(text, what):
    """See recordOf in update.js: a pristine record with a files object, or refused naming `what`."""
    try:
        record = json.loads(text)
    except ValueError:
        record = None
    if not (isinstance(record, dict) and isinstance(record.get("files"), dict)):
        raise ValueError("%s holds no record of the files setup wrote" % what)
    return record


def _git_file(root, name):
    """See gitFile in update.js: the file in git's folder that holds the record `name` names."""
    try:
        out = subprocess.run(["git", "-C", root, "rev-parse", "--git-path", name],
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError:
        return None
    if out.returncode != 0:
        return None
    try:
        path = out.stdout.decode("utf-8").strip()
    except UnicodeDecodeError:
        return None
    return path if os.path.isabs(path) else os.path.join(root, path)


def _local_bases(root):
    """See localBases in update.js: the bases the last finished update in this clone settled, or None."""
    settled = _settled_paths(root)
    path = _git_file(root, AFTER)
    if settled is None or path is None:
        return None
    what = "the record the last update wrote"
    try:
        with open(path, "rb") as fh:
            record = _record_of(fh.read().decode("utf-8").replace("\r\n", "\n"), what)
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    return {p: record["files"][p] for p in settled if isinstance(record["files"].get(p), str)}


def forget_local_record(root):
    """See forgetLocalRecord in update.js: updates decide against the branch's record until one finishes."""
    path = _git_file(root, DONE)
    if path is not None and os.path.lexists(path):
        os.remove(path)


def _mark_local_record_done(root, settled):
    path = _git_file(root, DONE)
    if path is not None:
        with open(path, "w", encoding="utf-8", newline="") as fh:
            fh.write(json.dumps(sorted(settled, key=_code_units), ensure_ascii=False, separators=(",", ":")))


def _settled_paths(root):
    """See settledPaths in update.js: the paths the done mark lists, or None."""
    path = _git_file(root, DONE)
    if path is None or not os.path.isfile(path) or os.path.islink(path):
        return None
    try:
        with open(path, "rb") as fh:
            settled = json.loads(fh.read().decode("utf-8"))
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    return settled if isinstance(settled, list) and all(isinstance(p, str) for p in settled) else None


def _unsettle(root, paths):
    """See unsettle in update.js: takes `paths` off the done mark's list."""
    settled = _settled_paths(root)
    if settled is None:
        forget_local_record(root)
        return
    kept = [p for p in settled if p not in paths]
    if len(kept) < len(settled):
        _mark_local_record_done(root, kept)


def _git_ignored(root, paths):
    """See gitIgnored in update.js: the paths among `paths` that git ignores; none when the check fails."""
    if not paths:
        return []
    try:
        run = subprocess.run(["git", "-C", root, "check-ignore", "-z", "--stdin"],
                             input="".join(p + "\0" for p in paths).encode("utf-8"),
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError:
        return []
    if run.returncode != 0:
        return []
    return [p for p in run.stdout.decode("utf-8").split("\0") if p]


def _with_local_bases(root, pristine, theirs):
    """See withLocalBases in update.js: the record with each git-ignored file's base from this clone's
    last update, and the paths whose base it took.
    """
    local = _local_bases(root)
    if local is None:
        return pristine, []
    named = [p for p in local
             if _safe(p) and (p in pristine["files"] or p in theirs)
             and os.path.exists(os.path.join(root, *p.split("/")))]
    ignored = _git_ignored(root, named)
    if not ignored:
        return pristine, []
    return _with_bases(pristine, {path: local[path] for path in ignored}), ignored


def _with_shipped_bases(root, pristine, theirs, read, owned, version):
    """See withShippedBases in update.js: a copy equal to a text develop's newer record names is unedited."""
    paths = [p for p in dict.fromkeys([*pristine["files"], *theirs]) if not is_owned(p, owned)]
    return _with_bases(pristine, shipped_bases(root, pristine, paths, read, version))


def _with_bases(pristine, bases):
    """See withBases in update.js."""
    if not bases:
        return pristine
    files = dict(pristine["files"], **bases)
    return dict(pristine, files={p: files[p] for p in sorted(files, key=_code_units)})


def _text_for(texts, path):
    """See textFor in update.js: the text a dict holds for a path, or None."""
    text = texts.get(path) if isinstance(texts, dict) else None
    return text if isinstance(text, str) else None


def _is_put_back(root, path, copy, held):
    """See isPutBack in update.js: whether the copy is the last commit's, and that commit older than the update."""
    committed, record = text_at(root, "HEAD", path), record_at(root, "HEAD") or {}
    return (copy is not None and committed is not None and committed.replace("\r\n", "\n") == copy
            and held in (_text_for(record.get("files"), path), _text_for(record.get("held"), path)))


def _base_to_keep(root, before, path, today):
    """See baseToKeep in update.js: the held text when the file is known to hold it, else the older base."""
    base, held = _text_for(before["files"], path), _text_for(before.get("held"), path)
    if held is None or held == today:
        return base
    copy = _reader(root)(path)
    if copy == held:
        return held
    known = (today is not None and _is_put_back(root, path, copy, held)
             and _has_landed(copy, base, held, git_merge) and not _has_landed(copy, held, today, git_merge))
    return held if known else base


def keep_base(root, paths, state_json):
    """See keepBase in update.js: bases go back to the ones _base_to_keep picks, and the text they replace is held."""
    bad = [p for p in paths if not _safe(p)]
    if bad:
        raise ValueError("Refusing paths outside the repo: %s" % ", ".join(bad))
    current = _reader(root)(PRISTINE)
    if current is None:
        raise ValueError("%s is missing: this repo was not set up with /bindwright:setup" % PRISTINE)
    what = "the record of the bases the last update used"
    saved = _git_file(root, BEFORE)
    previous = None if saved is None else read_state(saved, what)
    if previous is None:
        raise ValueError("No record from before the last update: run /bindwright:update first")
    try:
        text = previous.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("%s is not UTF-8 text" % what)
    before = _record_of(text.replace("\r\n", "\n"), what)
    state = _record_of(current, PRISTINE)
    held = state.get("held")
    held = dict(held) if isinstance(held, dict) else {}
    result = {"kept": [], "dropped": []}
    for path in paths:
        # Only the first hold counts: a repeat would read the base already put back.
        if path in state["files"] and path not in held:
            held[path] = state["files"][path]
        base = _base_to_keep(root, before, path, held.get(path))
        if base is not None:
            state["files"][path] = base
            result["kept"].append(path)
        else:
            state["files"].pop(path, None)
            result["dropped"].append(path)
    # Sorted as plan_update writes them, so a base put back lands at its place, not at the end.
    state["files"] = {p: state["files"][p] for p in sorted(state["files"], key=_code_units)}
    if held:
        state["held"] = {p: held[p] for p in sorted(held, key=_code_units)}
    else:
        state.pop("held", None)
    refuse_links(root, [PRISTINE])
    # The record the last update wrote keeps the newer bases, which would undo the hold of a
    # git-ignored file.
    _unsettle(root, paths)
    _put_record(root, state_json(state))
    return result
