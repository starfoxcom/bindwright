// What the CI reviews of one repo run on, beside Bindwright's picks, for /bindwright:setup
// and /bindwright:update to ask about (--review-models DIR). Read only. The Python twin is
// review_status.py.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  REVIEW_EFFORT_LEVELS, REVIEW_MODELS_RULE, REVIEW_MODEL_NAMES, REVIEW_PICKS, REVIEW_TIERS, REVIEW_TRIALS_PAGE,
  isReviewModels, isTierChoice, reviewModelsFor,
} from "./review-models.js";

const ANSWERS = ".bindwright/project.json";
const PRISTINE = ".bindwright/pristine.json";
const GATE = ".github/review-gate.yml";

const SECTION = /^([a-z_]+):/;
const SETTING = /^[ \t]+(model|effort|fallback_model|fallback_effort):[ \t]*["']?([A-Za-z0-9.-]+)["']?[ \t]*(?:#.*)?$/;
// Where a gate file names the backup: each tier's own lines, then the shared ones.
const BACKUP_LINES = [["routine", "fallback_"], ["deep", "fallback_"], ["fallback", ""]];

const same = (a, b) => a.model === b.model && a.effort === b.effort;

/**
 * Each tier's { model, effort } in a review-gate.yml text. A tier is null when the file names
 * none the answers can hold, as when the two tiers keep different backups.
 */
export function modelsInGate(text) {
  const found = {};
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    section = SECTION.exec(line)?.[1] ?? section;
    const setting = SETTING.exec(line);
    if (setting !== null) found[`${section}.${setting[1]}`] = setting[2];
  }
  const pair = (name, prefix) => {
    const choice = { model: found[`${name}.${prefix}model`], effort: found[`${name}.${prefix}effort`] };
    return isTierChoice(choice) ? choice : null;
  };
  const backups = BACKUP_LINES.map(([name, prefix]) => pair(name, prefix)).filter((choice) => choice !== null);
  const isOneBackup = backups.length > 0 && backups.every((choice) => same(choice, backups[0]));
  return { routine: pair("routine", ""), deep: pair("deep", ""), backup: isOneBackup ? backups[0] : null };
}

/**
 * The tiers the project has not answered for whose models differ from today's picks. `moved`:
 * the repo still has the text the last setup or update wrote, so the pick changed since.
 * `own`: the repo changed the file itself.
 */
export function compareWithPicks(saved, used, recorded) {
  const picks = reviewModelsFor(null);
  const moved = [];
  const own = [];
  for (const tier of REVIEW_TIERS) {
    const now = used?.[tier] ?? null;
    const before = recorded?.[tier] ?? null;
    if (saved?.[tier] !== undefined || now === null || before === null || same(now, picks[tier])) continue;
    if (same(now, before)) moved.push({ tier, from: now, to: picks[tier] });
    else own.push({ tier, ...now });
  }
  return { moved, own };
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

function readJson(folder, name) {
  const text = readText(join(folder, name));
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError) throw new Error(`${name} is not valid JSON`);
    throw err;
  }
}

/** Bindwright's picks with their reasons, and where the repo at `folder` stands against them. */
export function reviewStatus(folder) {
  const saved = readJson(folder, ANSWERS)?.advanced?.reviewModels ?? null;
  if (!isReviewModels(saved)) throw new Error(`Invalid answers: ${REVIEW_MODELS_RULE}`);
  const gate = readText(join(folder, GATE));
  const written = readJson(folder, PRISTINE)?.files?.[GATE];
  const used = gate === null ? null : modelsInGate(gate);
  const recorded = typeof written === "string" ? modelsInGate(written) : null;
  const picks = REVIEW_TIERS.map((tier) => {
    const { model, effort, why } = REVIEW_PICKS[tier];
    return { tier, name: REVIEW_MODEL_NAMES[model], model, effort, why };
  });
  const models = Object.entries(REVIEW_MODEL_NAMES).map(([model, name]) => ({ model, name }));
  const today = { picks, models, efforts: REVIEW_EFFORT_LEVELS, page: REVIEW_TRIALS_PAGE };
  return { ...today, saved, used, ...compareWithPicks(saved, used, recorded) };
}
