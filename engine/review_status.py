# Python twin of review-status.js: what the CI reviews of one repo run on, beside what its
# setup would write, for /bindwright:setup and /bindwright:update to ask about
# (--review-models DIR). Read only.

import json
import os
import re

from review_models import (
    REVIEW_EFFORT_LEVELS, REVIEW_MODELS_RULE, REVIEW_MODEL_NAMES, REVIEW_PICKS, REVIEW_TIERS, REVIEW_TRIALS_PAGE,
    is_review_models, is_tier_choice, review_models_for,
)

ANSWERS = ".bindwright/project.json"
GATE = ".github/review-gate.yml"
GATE_SCRIPT = ".github/scripts/review_gate.py"

LINE = re.compile(r"( *)([a-z_]+):\s*(.*)")
QUOTED = re.compile(r"([\"'])(.*)\1")
SCRIPT_DEFAULT = re.compile(r'"((?:routine|deep|fallback)\.(?:model|effort))": "([^"\n]*)"')


def _given_settings(gate):
    """The `section.key` settings a review-gate.yml text gives, read as review_gate.py reads them."""
    given = {}
    section = None
    for raw in re.split(r"\r?\n", gate):
        line = LINE.fullmatch(raw.split("#", 1)[0].rstrip())
        if line is None:
            continue
        indent, key, value = line.groups()
        if indent:
            quoted = QUOTED.fullmatch(value)
            given["%s.%s" % (section, key)] = quoted.group(2) if quoted else value
        else:
            section = None if value else key
    return given


def models_in_use(gate, script):
    """The {"model", "effort"} each review and its backup really run on.

    The review's own line counts first, for a backup then the shared `fallback` one, then the
    default in the repo's own gate script. One is None when the gate would refuse it; a refused
    shared line counts for both backups, used or not.
    """
    given = _given_settings(gate)
    shared = {**dict(SCRIPT_DEFAULT.findall(script)), **given}

    def checked(model, effort):
        choice = {"model": model, "effort": effort}
        return choice if is_tier_choice(choice) else None

    def review(tier):
        return checked(*(shared.get("%s.%s" % (tier, key)) for key in ("model", "effort")))

    shared_backup = review("fallback")

    def backup(tier):
        return shared_backup and checked(*(given.get("%s.fallback_%s" % (tier, key), shared_backup[key])
                                           for key in ("model", "effort")))

    return {"routine": review("routine"), "deep": review("deep"),
            "routineBackup": backup("routine"), "deepBackup": backup("deep")}


def differences(saved, used):
    """The tiers that run on something else than the project's answers would write, whoever
    changed them. "now" is None when one answer cannot hold it: two different backups, or a
    refused value.
    """
    expected = review_models_for(saved)
    is_one_backup = used["routineBackup"] == used["deepBackup"]
    now = {"routine": used["routine"], "deep": used["deep"], "backup": used["routineBackup"] if is_one_backup else None}
    return [{"tier": tier, "now": now[tier], "expected": expected[tier]}
            for tier in REVIEW_TIERS if now[tier] != expected[tier]]


def _read_text(path):
    """The text of a file, or None when it does not exist."""
    try:
        with open(path, encoding="utf-8", newline="") as fh:
            return fh.read()
    except FileNotFoundError:
        return None


def _value(data, key):
    """data[key], or None when `data` is no object or lacks the key."""
    return data.get(key) if isinstance(data, dict) else None


def _read_advanced(folder):
    """The `advanced` answers saved in the repo, or None when it has none."""
    text = _read_text(os.path.join(folder, ANSWERS))
    if text is None:
        return None
    try:
        return _value(json.loads(text), "advanced")
    except ValueError:
        raise ValueError("%s is not valid JSON" % ANSWERS) from None


def review_status(folder):
    """Bindwright's picks with their reasons, and where the repo at `folder` stands against them."""
    advanced = _read_advanced(folder)
    saved = _value(advanced, "reviewModels")
    if not is_review_models(saved):
        raise ValueError("Invalid answers: %s" % REVIEW_MODELS_RULE)
    # The gate script runs the reviews, on its own defaults when the repo has no gate file.
    script = None if _value(advanced, "aiReview") is False else _read_text(os.path.join(folder, GATE_SCRIPT))
    used = None if script is None else models_in_use(_read_text(os.path.join(folder, GATE)) or "", script)
    picks = [{"tier": tier, "name": REVIEW_MODEL_NAMES[pick["model"]], **pick} for tier, pick in REVIEW_PICKS.items()]
    models = [{"model": model, "name": name} for model, name in REVIEW_MODEL_NAMES.items()]
    today = {"picks": picks, "models": models, "efforts": REVIEW_EFFORT_LEVELS, "page": REVIEW_TRIALS_PAGE}
    return {**today, "saved": saved, "used": used, "differ": [] if used is None else differences(saved, used)}
