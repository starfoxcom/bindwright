// What the CI reviews of one repo run on, beside what its setup would write, for
// /bindwright:setup and /bindwright:update to ask about (--review-models DIR). Read only.
// The Python twin is review_status.py.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  REVIEW_EFFORT_LEVELS, REVIEW_MODELS_RULE, REVIEW_MODEL_NAMES, REVIEW_PICKS, REVIEW_TIERS, REVIEW_TRIALS_PAGE,
  isReviewModels, isTierChoice, reviewModelsFor,
} from "./review-models.js";

const ANSWERS = ".bindwright/project.json";
const GATE = ".github/review-gate.yml";
const GATE_SCRIPT = ".github/scripts/review_gate.py";

const LINE = /^( *)([a-z_]+):\s*(.*)$/;
const QUOTED = /^(["'])(.*)\1$/;
const SCRIPT_DEFAULT = /"((?:routine|deep|fallback)\.(?:model|effort))": "([^"\n]*)"/g;

// The `section.key` settings a review-gate.yml text gives, read as review_gate.py reads them.
function givenSettings(gate) {
  const given = new Map();
  let section = null;
  for (const raw of gate.split(/\r?\n/)) {
    const line = LINE.exec(raw.split("#", 1)[0].trimEnd());
    if (line === null) continue;
    const [, indent, key, value] = line;
    if (indent !== "") given.set(`${section}.${key}`, value.replace(QUOTED, "$2"));
    else section = value === "" ? key : null;
  }
  return given;
}

/**
 * The { model, effort } each review and its backup really run on: the review's own line, for a
 * backup then the shared `fallback` one, then the default in the repo's own gate script.
 * One is null when the gate would refuse it; a refused shared line counts for both backups, used or not.
 */
export function modelsInUse(gate, script) {
  const given = givenSettings(gate);
  const defaults = new Map(Array.from(script.matchAll(SCRIPT_DEFAULT), ([, name, value]) => [name, value]));
  const shared = (name) => given.get(name) ?? defaults.get(name);
  const checked = (model, effort) => (isTierChoice({ model, effort }) ? { model, effort } : null);
  const review = (tier) => checked(shared(`${tier}.model`), shared(`${tier}.effort`));
  const sharedBackup = checked(shared("fallback.model"), shared("fallback.effort"));
  const backup = (tier) => sharedBackup && checked(
    given.get(`${tier}.fallback_model`) ?? sharedBackup.model,
    given.get(`${tier}.fallback_effort`) ?? sharedBackup.effort,
  );
  return {
    routine: review("routine"), deep: review("deep"), routineBackup: backup("routine"), deepBackup: backup("deep"),
  };
}

const same = (a, b) => a?.model === b?.model && a?.effort === b?.effort;

/**
 * The tiers that run on something else than the project's answers would write, whoever changed
 * them. `now` is null when one answer cannot hold it: two different backups, or a refused value.
 */
export function differences(saved, used) {
  const expected = reviewModelsFor(saved);
  const { routine, deep, routineBackup, deepBackup } = used;
  const now = { routine, deep, backup: same(routineBackup, deepBackup) ? routineBackup : null };
  return REVIEW_TIERS.filter((tier) => !same(now[tier], expected[tier]))
    .map((tier) => ({ tier, now: now[tier], expected: expected[tier] }));
}

// The text of a file, or null when it does not exist.
function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

// The `advanced` answers saved in the repo, or null when it has none.
function readAdvanced(folder) {
  const text = readText(join(folder, ANSWERS));
  if (text === null) return null;
  try {
    return JSON.parse(text)?.advanced ?? null;
  } catch (err) {
    if (err instanceof SyntaxError) throw new Error(`${ANSWERS} is not valid JSON`);
    throw err;
  }
}

/** Bindwright's picks with their reasons, and where the repo at `folder` stands against them. */
export function reviewStatus(folder) {
  const advanced = readAdvanced(folder);
  const saved = advanced?.reviewModels ?? null;
  if (!isReviewModels(saved)) throw new Error(`Invalid answers: ${REVIEW_MODELS_RULE}`);
  // The gate script runs the reviews, on its own defaults when the repo has no gate file.
  const script = advanced?.aiReview === false ? null : readText(join(folder, GATE_SCRIPT));
  const used = script === null ? null : modelsInUse(readText(join(folder, GATE)) ?? "", script);
  const picks = REVIEW_TIERS.map((tier) => {
    const { model, effort, why } = REVIEW_PICKS[tier];
    return { tier, name: REVIEW_MODEL_NAMES[model], model, effort, why };
  });
  const models = Object.entries(REVIEW_MODEL_NAMES).map(([model, name]) => ({ model, name }));
  const today = { picks, models, efforts: REVIEW_EFFORT_LEVELS, page: REVIEW_TRIALS_PAGE };
  return { ...today, saved, used, differ: used === null ? [] : differences(saved, used) };
}
