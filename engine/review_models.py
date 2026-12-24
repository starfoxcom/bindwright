# Python twin of review-models.js: the models the CI reviews run on, why each was
# picked, and the check of a project's own choice.

import re

# This repo's own review workflows run on these. The routine and deep models must be
# ones the pinned claude-code-action accepts; the backup runs on the CLI_VERSION the
# workflow templates install, so it must be one that version accepts. Change them
# together with those pins, never on their own. "why" is read to the user as it stands.
REVIEW_PICKS = {
    "routine": {
        "model": "claude-sonnet-5-6",
        "effort": "medium",
        "why": "On 85 past commits with known defects it let 2 through, 1 of them serious. "
               "The pick before it let 34 through, 25 of them serious, and cost about three times as much. "
               "It is stricter on clean ones: it blocked 2 of 8, and the pick before it none.",
    },
    "deep": {
        "model": "claude-opus-5-6",
        "effort": "high",
        "why": "It let 2 light defects through and blocked 2 of 8 clean changes. The pick before it let "
               "1 medium and 3 light ones through and blocked none. That is a small lead, "
               "at about 30% less per review.",
    },
    "backup": {
        "model": "claude-opus-5-5",
        "effort": "high",
        "why": "It runs only when the main model gives no review. No newer model has been tested as the backup.",
    },
}

# The models the trials compared, which the review workflows are known to run.
REVIEW_MODEL_NAMES = {
    "claude-sonnet-5-6": "Sonnet 5.6",
    "claude-opus-5-6": "Opus 5.6",
    "claude-opus-5-5": "Opus 5.5",
    "claude-fable-5-2": "Fable 5.2",
}

REVIEW_TRIALS_PAGE = "https://github.com/starfoxcom/bindwright/blob/main/docs/review-model-trials.md"
REVIEW_TIERS = list(REVIEW_PICKS)
REVIEW_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"]
# The shape review_gate.py takes for a model in .github/review-gate.yml.
MODEL_ID = re.compile(r"[a-z0-9][a-z0-9.-]{0,63}")

REVIEW_MODELS_RULE = ("reviewModels must be null or hold one or more of routine, deep and backup, "
                      "each with a model id and an effort of low, medium, high, xhigh or max")


def is_tier_choice(choice):
    """Whether `choice` is one tier's {"model", "effort"} and nothing else."""
    return (isinstance(choice, dict) and len(choice) == 2
            and isinstance(choice.get("model"), str) and MODEL_ID.fullmatch(choice["model"]) is not None
            and isinstance(choice.get("effort"), str) and choice["effort"] in REVIEW_EFFORT_LEVELS)


def is_review_models(chosen):
    """Whether `chosen` is a valid reviewModels answer: None, or the tiers the project chose itself."""
    if chosen is None:
        return True
    return (isinstance(chosen, dict) and len(chosen) > 0
            and all(tier in REVIEW_PICKS and is_tier_choice(choice) for tier, choice in chosen.items()))


def review_models_for(chosen):
    """Each tier's {"model", "effort"}: the project's own choice, or Bindwright's pick."""
    own = chosen or {}
    picked = {tier: own.get(tier, REVIEW_PICKS[tier]) for tier in REVIEW_TIERS}
    return {tier: {"model": pick["model"], "effort": pick["effort"]} for tier, pick in picked.items()}
