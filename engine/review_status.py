# Python twin of review-status.js: what the CI reviews of one repo run on, beside
# Bindwright's picks, for /bindwright:setup and /bindwright:update to ask about
# (--review-models DIR). Read only.

import json
import os
import re

from review_models import (
    REVIEW_EFFORT_LEVELS, REVIEW_MODELS_RULE, REVIEW_MODEL_NAMES, REVIEW_PICKS, REVIEW_TIERS, REVIEW_TRIALS_PAGE,
    is_review_models, is_tier_choice, review_models_for,
)

ANSWERS = ".bindwright/project.json"
PRISTINE = ".bindwright/pristine.json"
GATE = ".github/review-gate.yml"

SECTION = re.compile(r"([a-z_]+):")
SETTING = re.compile(
    r"[ \t]+(model|effort|fallback_model|fallback_effort):[ \t]*[\"']?([A-Za-z0-9.-]+)[\"']?[ \t]*(?:#.*)?")
# Where a gate file names the backup: each tier's own lines, then the shared ones.
BACKUP_LINES = [("routine", "fallback_"), ("deep", "fallback_"), ("fallback", "")]


def models_in_gate(text):
    """Each tier's {"model", "effort"} in a review-gate.yml text.

    A tier is None when the file names none the answers can hold, as when the two tiers
    keep different backups.
    """
    found = {}
    section = ""
    for line in re.split(r"\r?\n", text):
        heading = SECTION.match(line)
        section = heading.group(1) if heading else section
        setting = SETTING.fullmatch(line)
        if setting:
            found["%s.%s" % (section, setting.group(1))] = setting.group(2)

    def pair(name, prefix):
        choice = {key: found.get("%s.%s%s" % (name, prefix, key)) for key in ("model", "effort")}
        return choice if is_tier_choice(choice) else None

    backups = [choice for choice in (pair(*line) for line in BACKUP_LINES) if choice is not None]
    is_one_backup = len(backups) > 0 and all(choice == backups[0] for choice in backups)
    return {"routine": pair("routine", ""), "deep": pair("deep", ""), "backup": backups[0] if is_one_backup else None}


def compare_with_picks(saved, used, recorded):
    """The tiers the project has not answered for whose models differ from today's picks.

    "moved": the repo still has the text the last setup or update wrote, so the pick changed
    since. "own": the repo changed the file itself.
    """
    picks = review_models_for(None)
    moved, own = [], []
    for tier in REVIEW_TIERS:
        now = (used or {}).get(tier)
        before = (recorded or {}).get(tier)
        if tier in (saved or {}) or now is None or before is None or now == picks[tier]:
            continue
        if now == before:
            moved.append({"tier": tier, "from": now, "to": picks[tier]})
        else:
            own.append({"tier": tier, **now})
    return {"moved": moved, "own": own}


def _read_text(path):
    """The text of a file, or None when it does not exist."""
    try:
        with open(path, encoding="utf-8", newline="") as fh:
            return fh.read()
    except FileNotFoundError:
        return None


def _read_json(folder, name):
    text = _read_text(os.path.join(folder, name))
    if text is None:
        return None
    try:
        return json.loads(text)
    except ValueError:
        raise ValueError("%s is not valid JSON" % name) from None


def _value(data, key):
    """data[key], or None when `data` is no object or lacks the key."""
    return data.get(key) if isinstance(data, dict) else None


def review_status(folder):
    """Bindwright's picks with their reasons, and where the repo at `folder` stands against them."""
    saved = _value(_value(_read_json(folder, ANSWERS), "advanced"), "reviewModels")
    if not is_review_models(saved):
        raise ValueError("Invalid answers: %s" % REVIEW_MODELS_RULE)
    gate = _read_text(os.path.join(folder, GATE))
    written = _value(_value(_read_json(folder, PRISTINE), "files"), GATE)
    used = None if gate is None else models_in_gate(gate)
    recorded = models_in_gate(written) if isinstance(written, str) else None
    picks = [{"tier": tier, "name": REVIEW_MODEL_NAMES[pick["model"]], **pick} for tier, pick in REVIEW_PICKS.items()]
    models = [{"model": model, "name": name} for model, name in REVIEW_MODEL_NAMES.items()]
    today = {"picks": picks, "models": models, "efforts": REVIEW_EFFORT_LEVELS, "page": REVIEW_TRIALS_PAGE}
    return {**today, "saved": saved, "used": used, **compare_with_picks(saved, used, recorded)}
