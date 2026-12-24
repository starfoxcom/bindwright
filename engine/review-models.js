// The models the CI reviews run on: Bindwright's picks, why each was picked, and the
// check of a project's own choice. The Python twin is review_models.py. Nothing here
// reads a file, since the page's preview loads it too.

// This repo's own review workflows run on these. The routine and deep models must be
// ones the pinned claude-code-action accepts; the backup runs on the CLI_VERSION the
// workflow templates install, so it must be one that version accepts. Change them
// together with those pins, never on their own. `why` is read to the user as it stands.
export const REVIEW_PICKS = {
  routine: {
    model: "claude-sonnet-5-6",
    effort: "medium",
    why: "On 85 past commits with known defects it let 2 through, 1 of them serious. "
      + "The pick before it let 34 through, 25 of them serious, and cost about three times as much. "
      + "It is stricter on clean ones: it blocked 2 of 8, and the pick before it none.",
  },
  deep: {
    model: "claude-opus-5-6",
    effort: "high",
    why: "It let 2 light defects through and blocked 2 of 8 clean changes. The pick before it let "
      + "1 medium and 3 light ones through and blocked none. That is a small lead, "
      + "at about 30% less per review.",
  },
  backup: {
    model: "claude-opus-5-5",
    effort: "high",
    why: "It runs only when the main model gives no review. No newer model has been tested as the backup.",
  },
};

// The models the trials compared, which the review workflows are known to run.
export const REVIEW_MODEL_NAMES = {
  "claude-sonnet-5-6": "Sonnet 5.6",
  "claude-opus-5-6": "Opus 5.6",
  "claude-opus-5-5": "Opus 5.5",
  "claude-fable-5-2": "Fable 5.2",
};

export const REVIEW_TRIALS_PAGE = "https://github.com/starfoxcom/bindwright/blob/main/docs/review-model-trials.md";
export const REVIEW_TIERS = Object.keys(REVIEW_PICKS);
export const REVIEW_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
// The shape review_gate.py takes for a model in .github/review-gate.yml.
const MODEL_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** Whether `choice` is one tier's { model, effort } and nothing else. */
export function isTierChoice(choice) {
  return isObject(choice) && Object.keys(choice).length === 2
    && typeof choice.model === "string" && MODEL_ID.test(choice.model)
    && REVIEW_EFFORT_LEVELS.includes(choice.effort);
}

export const REVIEW_MODELS_RULE = "reviewModels must be null or hold one or more of routine, deep and backup, "
  + "each with a model id and an effort of low, medium, high, xhigh or max";

/** Whether `chosen` is a valid reviewModels answer: null, or the tiers the project chose itself. */
export function isReviewModels(chosen) {
  if (chosen === null) return true;
  return isObject(chosen) && Object.keys(chosen).length > 0
    && Object.entries(chosen).every(([tier, choice]) => REVIEW_TIERS.includes(tier) && isTierChoice(choice));
}

/** Each tier's { model, effort }: the project's own choice, or Bindwright's pick. */
export function reviewModelsFor(chosen) {
  return Object.fromEntries(REVIEW_TIERS.map((tier) => {
    const { model, effort } = chosen?.[tier] ?? REVIEW_PICKS[tier];
    return [tier, { model, effort }];
  }));
}
