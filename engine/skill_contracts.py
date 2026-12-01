"""Builds a project's skill-check contracts from the template's example file, for the project's
answers in .bindwright/project.json, and settles them against the copy kept per project in
skill-contracts.json under the Claude config folder. Standard library, Python 3.8+.

A project's key keeps the template's steps it last settled on under "_base". The next build is
merged into the project's own steps against that base, a three-way merge by each step's "id": a
field the project left as the base takes the template's value, a field the template left as the
base keeps the project's, and a field both changed differently is a conflict, offered with the
template's value. A key from before "_base" uses the "_offered" steps it turned down as its base,
and a key with neither is offered the template's steps whole.

Every refusal is a HomeError. Writes go through _atomic_write, and only when the content changes.
"""

import json
import os
import re

from home_files import HomeError, _atomic_write, _claude
from model import expand_answers

EXAMPLE_FILE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), os.pardir, "_core", "global-template", "mods",
    "skill-check", "skill-contracts.example.json")
OFFERED = "_offered"
BASE = "_base"
MISSING = object()
ACTIONS = ("accept", "decline")
# The answer name is everything before the first "=" or "!=", the value everything after it.
WHEN_ENTRY = re.compile(r"^([^=!]+)(!?=)(.*)$")


def _read_json_object(file, what):
    try:
        with open(file, encoding="utf-8") as handle:
            data = json.load(handle)
    except ValueError:
        raise HomeError(what + " is not valid JSON: " + file)
    if not isinstance(data, dict):
        raise HomeError(what + " is not a JSON object: " + file)
    return data


def _project_answers(root):
    file = os.path.join(root, ".bindwright", "project.json")
    if not os.path.isfile(file):
        raise HomeError("No project answers file: " + file)
    # Read as the engine binds it: defaults filled in, and a removed tool read as custom.
    advanced = expand_answers(_read_json_object(file, "The project answers file")).get("advanced")
    if not isinstance(advanced, dict):
        raise HomeError("No advanced object in " + file)
    return advanced


def _answer_text(advanced, answer):
    value = advanced.get(answer)
    if value is None:
        # A project with no code host set is on GitHub, which is what the example assumes.
        return "github" if answer == "codeHost" else ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _when_holds(entry, advanced):
    match = WHEN_ENTRY.match(entry) if isinstance(entry, str) else None
    if match is None:
        raise HomeError("Bad when entry: " + str(entry))
    answer, operator, value = match.groups()
    equal = _answer_text(advanced, answer) == value
    return equal if operator == "=" else not equal


def _step_holds(step, advanced):
    return all(_when_holds(entry, advanced) for entry in step.get("when", []))


def _without_when(step):
    return {name: value for name, value in step.items() if name != "when"}


def _steps_for(advanced):
    example = _read_json_object(EXAMPLE_FILE, "The skill contracts example")
    skills = example.get("*")
    if not isinstance(skills, dict):
        raise HomeError("No \"*\" entry in " + EXAMPLE_FILE)
    built = {}
    for skill, steps in skills.items():
        kept = [_without_when(step) for step in steps if _step_holds(step, advanced)]
        if kept:
            built[skill] = kept
    return built


def _contracts_file(home):
    config_dir = os.environ.get("CLAUDE_CONFIG_DIR") or _claude(home)
    return os.path.join(config_dir, "skill-contracts.json")


def _load_contracts(file):
    if not os.path.isfile(file):
        return {}
    return _read_json_object(file, "The skill contracts file")


def _entry(data, key):
    if key not in data:
        return None
    if not isinstance(data[key], dict):
        raise HomeError("The skill contracts entry for " + key + " is not an object")
    return data[key]


def _own_steps(entry):
    own = {name: steps for name, steps in entry.items() if name not in (OFFERED, BASE)}
    for skills in [own] + [entry[name] for name in (OFFERED, BASE) if name in entry]:
        if not isinstance(skills, dict) or not all(
                isinstance(steps, list) and all(_is_step(step) for step in steps)
                for steps in skills.values()):
            raise HomeError("A skill contracts entry holds something other than lists of steps")
    return own


def _is_step(step):
    return isinstance(step, dict) and all(isinstance(step.get(name, ""), str) for name in ("id", "step"))


def _keyed(steps, ids):
    """The steps with each one's id written first."""
    return [{"id": step_id, **{name: value for name, value in step.items() if name != "id"}}
            for step_id, step in zip(ids, steps)]


def _step_ids(steps, base_steps):
    """Each step's id: its own, else the id of the base step with the same label, else, when as
    many steps as base steps are left over, the left-over base step's at the same place among
    them, else one of the project's own. None when two steps share an id."""
    labels = {}
    for base in base_steps:
        labels.setdefault(base.get("step"), base.get("id"))
    ids = [step.get("id") or labels.get(step.get("step")) for step in steps]
    left = [base.get("id") for base in base_steps if base.get("id") not in ids]
    gaps = [place for place, step_id in enumerate(ids) if step_id is None]
    for number, place in enumerate(gaps):
        ids[place] = left[number] if len(left) == len(gaps) else "own " + str(place + 1)
    return ids if len(set(ids)) == len(ids) else None


def _merged_fields(own, base, new):
    """One step merged field by field, under the new step's id, and the names of the fields both
    sides changed differently."""
    merged, clashes = {"id": new["id"]}, []
    names = list(new) + [name for name in list(own) + list(base) if name not in new]
    for name in dict.fromkeys(name for name in names if name != "id"):
        mine, was, theirs = own.get(name, MISSING), base.get(name, MISSING), new.get(name, MISSING)
        value = mine if mine != was and theirs == was else theirs
        if mine != was and theirs != was and theirs != mine:
            clashes.append(name)
        if value is not MISSING:
            merged[name] = value
    return merged, clashes


def _merged_skill(own, base, new):
    """A skill's steps merged against its base, and its conflicts as (step id, field) pairs; a
    field of None means the step itself. None when the project's steps cannot line up."""
    if not base and not new:
        return own, []
    own_ids = _step_ids(own, base)
    if own_ids is None:
        return None
    # Every step carries its id from here on, so whole steps compare alike on both sides.
    own_by = {step["id"]: step for step in _keyed(own, own_ids)}
    base_by = {step["id"]: step for step in base}
    new_ids = [step["id"] for step in new]
    steps, conflicts = [], []
    for step in new:
        was, mine = base_by.get(step["id"]), own_by.get(step["id"])
        if mine is None:
            # Added by the template, or dropped by the project: kept dropped while the template
            # leaves it as it was.
            if was is None or step != was:
                steps.append(step)
                conflicts += [(step["id"], None)] if was is not None else []
            continue
        # A step both added under one id merges from an empty one, so differing fields clash.
        merged, clashes = _merged_fields(mine, was or {"id": step["id"]}, step)
        steps.append(merged)
        conflicts += [(step["id"], name) for name in clashes]
    for step_id in own_ids:
        if step_id in new_ids:
            continue
        # The project's own step, or one the template dropped that the project changed.
        if step_id not in base_by or own_by[step_id] != base_by[step_id]:
            steps.append(own_by[step_id])
            conflicts += [(step_id, None)] if step_id in base_by else []
    return steps, conflicts


def _merged(own, base, built):
    """The project's steps with the new build merged in, and a conflicts list for the update skill."""
    steps, conflicts = {}, []
    for skill in dict.fromkeys(list(built) + list(own)):
        new, mine, was = built.get(skill, []), own.get(skill, []), base.get(skill, [])
        result = _merged_skill(mine, was, new)
        if result is None:
            merged, clashes = new, [(None, None)]
        else:
            merged, clashes = result
        if merged or own.get(skill) == []:
            steps[skill] = merged
        conflicts += [{"skill": skill, "step": step, "field": field} for step, field in clashes]
    return steps, conflicts


def _canonical(skills):
    """The contract as skill-check reads it: each skill's steps without their ids and in no
    particular order, since an id only lines steps up and skill-check looks for every step."""
    return {skill: sorted(json.dumps({name: value for name, value in step.items() if name != "id"},
                                     sort_keys=True) for step in steps)
            for skill, steps in skills.items()}


def _base_of(entry, built):
    """The template steps the project last settled on: its "_base", or for a key kept before there
    was one, the "_offered" steps it turned down. A base step without an id takes the id of the
    built step with its label, or one of its own by place when the template has no such label.
    None when the key holds neither."""
    base = entry.get(BASE, entry.get(OFFERED))
    if not isinstance(base, dict):
        return None
    labels = {step["step"]: step["id"] for steps in built.values() for step in steps}
    return {skill: _keyed(steps, [step.get("id") or labels.get(step.get("step")) or "step " + str(place)
                                  for place, step in enumerate(steps, 1)])
            for skill, steps in base.items()}


def _own_keyed(own, base, built):
    """The project's steps, each with an id lined up against the base, or when two would share
    one, the build's for its label or one of its own by place. A decline writes these back, so a
    key is lined up at most once, against the base its steps grew from."""
    labels = {step["step"]: step["id"] for steps in built.values() for step in steps}
    keyed = {}
    for skill, steps in own.items():
        ids = _step_ids(steps, base.get(skill, [])) or [
            step.get("id") or labels.get(step.get("step")) or "own " + str(place)
            for place, step in enumerate(steps, 1)]
        keyed[skill] = _keyed(steps, ids)
    return keyed


def _offer(entry, built):
    """The steps to offer, the project's own steps with their ids, the conflicts and the case."""
    if entry is None:
        return built, {}, [], "missing"
    own = _own_steps(entry)
    base = _base_of(entry, built)
    own = _own_keyed(own, base or {}, built)
    offered = entry.get(OFFERED)
    if _canonical(own) == _canonical(built):
        return own, own, [], "same"
    if base is None:
        return built, own, [], "differs"
    if _canonical(base) == _canonical(built):
        # Nothing new from the template since the project settled: what it turned down stays so.
        return (offered, own, [], "declined") if isinstance(offered, dict) else (own, own, [], "same")
    steps, conflicts = _merged(own, base, built)
    if _canonical(steps) == _canonical(own):
        return own, own, [], "same"
    return steps, own, conflicts, "differs" if conflicts else "merged"


def _settled(data, key, steps, own, built, action):
    if action == "accept":
        return {**data, key: {**steps, BASE: built}}
    return {**data, key: {**own, OFFERED: steps, BASE: built}}


def skill_contracts(home, root, action=None):
    if action not in (None,) + ACTIONS:
        raise HomeError("Usage: skill-contracts ROOT [accept|decline]")
    if not os.path.isdir(root):
        raise HomeError("Not a folder: " + root)
    key = os.path.basename(os.path.normpath(os.path.abspath(root))).lower()
    built = _steps_for(_project_answers(root))
    file = _contracts_file(home)
    data = _load_contracts(file)
    entry = _entry(data, key)
    steps, own, conflicts, case = _offer(entry, built)
    if action is None:
        current = None if entry is None else _own_steps(entry)
        return {"file": file, "key": key, "case": case, "steps": steps, "current": current,
                "conflicts": conflicts}
    updated = _settled(data, key, steps, own, built, action)
    changed = updated != data
    if changed:
        _atomic_write(file, json.dumps(updated, indent=2, ensure_ascii=False) + "\n")
    return {"file": file, "key": key, "case": case, "changed": changed}
