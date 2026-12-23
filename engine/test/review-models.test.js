// The CI review models: the project's own choice reaches the gate file and the rules, an update
// keeps it, and --review-models says where the reviews run on something else. Both engines agree.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../model.js";
import { REVIEW_MODELS_RULE, REVIEW_MODEL_NAMES, REVIEW_PICKS, reviewModelsFor } from "../review-models.js";
import { bindResult, clone, pythonBind } from "./both-engines.js";
import { makeRepo } from "./bound-repo.js";
import { engines, needsPython, update } from "./update-run.js";

const GATE = ".github/review-gate.yml";
const TIERS = ".claude/rules/review-tiers.md";
const GATE_SCRIPT = ".github/scripts/review_gate.py";
const ANSWERS = ".bindwright/project.json";
const PICKS = reviewModelsFor(null);
const FORMER = { model: "claude-fable-5-2", effort: "low" };
const CHOSEN = { model: "claude-opus-5-6", effort: "xhigh" };

const answersWith = (reviewModels) => {
  const answers = defaults();
  answers.advanced.reviewModels = reviewModels;
  return answers;
};

// The model and effort lines of one tier's section, as setup writes them.
const tierLines = ({ model, effort }) => `  model: ${model}\n  effort: ${effort}\n`;
const reviewSection = (tier, choice, backup) => `${tier}:\n${tierLines(choice)}  max_turns: 120\n`
  + `  fallback_model: ${backup.model}\n  fallback_effort: ${backup.effort}\n`;
const withTier = (gate, tier, choice) => {
  const now = `${tier}:\n${tierLines(PICKS[tier])}`;
  assert.ok(gate.includes(now), `the gate file has no ${tier} section to change`);
  return gate.replace(now, `${tier}:\n${tierLines(choice)}`);
};

// Both engines' answer to --review-models for one folder.
function statusOf(folder) {
  const [js, py] = engines.map(([bin, args]) =>
    spawnSync(bin, [...args, "--review-models", folder], { encoding: "utf8" }));
  assert.equal(py.stdout, js.stdout);
  return JSON.parse(js.stdout);
}

const saveAnswers = (repo, reviewModels) => repo.write(ANSWERS, JSON.stringify(answersWith(reviewModels)));

test("every pick has a name and a reason to show", () => {
  for (const [tier, pick] of Object.entries(REVIEW_PICKS)) {
    assert.ok(REVIEW_MODEL_NAMES[pick.model], `${tier} has no name`);
    assert.ok(pick.why.length > 0, `${tier} has no reason`);
  }
});

const BINDS = [
  ["no choice follows the picks", null, PICKS],
  ["one tier chosen leaves the others on the picks", { deep: CHOSEN }, { ...PICKS, deep: CHOSEN }],
  ["a chosen backup reaches both tiers", { backup: FORMER }, { ...PICKS, backup: FORMER }],
];

for (const [name, chosen, expected] of BINDS) {
  test(`${name}, in the gate file and the rules`, needsPython, async () => {
    const answers = answersWith(chosen);
    const js = await bindResult(answers);
    assert.deepEqual(pythonBind([clone(answers)])[0], js);
    const files = new Map(js.files);
    const { routine, deep, backup } = expected;
    for (const [tier, choice] of [["routine", routine], ["deep", deep]]) {
      assert.ok(files.get(GATE).includes(reviewSection(tier, choice, backup)), `${tier} in the gate file`);
      const row = `\`${choice.model}\` at ${choice.effort} effort; backup \`${backup.model}\` at ${backup.effort} |`;
      assert.ok(files.get(TIERS).includes(row), `${tier} in the rules`);
    }
    assert.ok(files.get(GATE).includes(`fallback:\n${tierLines(backup)}`), "the shared backup");
  });
}

const REFUSALS = [
  ["an empty choice", {}],
  ["an unknown review", { nightly: CHOSEN }],
  ["a tier without an effort", { deep: { model: "claude-opus-5-6" } }],
  ["an unknown effort", { deep: { ...CHOSEN, effort: "huge" } }],
  ["a model that would add a line to the file", { deep: { ...CHOSEN, model: "opus\nrunner: x" } }],
  ["a list", [CHOSEN]],
];

for (const [name, chosen] of REFUSALS) {
  test(`refuses ${name} in both engines`, needsPython, async () => {
    const answers = answersWith(chosen);
    const refused = { error: `Invalid answers: ${REVIEW_MODELS_RULE}` };
    assert.deepEqual(await bindResult(answers), refused);
    assert.deepEqual(pythonBind([answers])[0], refused);
  });
}

// A repo bound while the routine pick was still the former one.
const boundBefore = (repo) => {
  const old = withTier(repo.pristine.files[GATE], "routine", FORMER);
  repo.pristine.files[GATE] = old;
  repo.write(GATE, old);
};

// Changes every line of the gate file that reads `from`, at least one.
const editGate = (from, to) => (repo) => {
  const gate = repo.read(GATE);
  assert.ok(gate.includes(from), `the gate file has no ${from}`);
  repo.write(GATE, gate.replaceAll(from, to));
};
const both = (...changes) => (repo) => changes.forEach((change) => change(repo));
const BACKUP_MODEL = `  fallback_model: ${PICKS.backup.model}\n`;
const BACKUP_EFFORT = `  fallback_effort: ${PICKS.backup.effort}\n`;
const formerBackup = editGate(BACKUP_MODEL, `  fallback_model: ${FORMER.model}\n`);

const formerScriptDefault = (repo) => repo.write(GATE_SCRIPT, repo.read(GATE_SCRIPT)
  .replace(`"routine.model": "${PICKS.routine.model}", "routine.effort": "${PICKS.routine.effort}"`,
    `"routine.model": "${FORMER.model}", "routine.effort": "${FORMER.effort}"`));
const deleteGate = (repo) => rmSync(repo.at(GATE));

const STATES = [
  ["a repo on today's picks", () => {}, []],
  ["a pick that changed since the last update", boundBefore,
    [{ tier: "routine", now: FORMER, expected: PICKS.routine }]],
  ["a model changed by hand", (repo) => repo.write(GATE, withTier(repo.read(GATE), "deep", CHOSEN)),
    [{ tier: "deep", now: CHOSEN, expected: PICKS.deep }]],
  ["a former pick the project chose to keep", (repo) => {
    boundBefore(repo);
    saveAnswers(repo, { routine: FORMER });
  }, []],
  ["a saved choice whose file went back to the pick", (repo) => saveAnswers(repo, { deep: CHOSEN }),
    [{ tier: "deep", now: PICKS.deep, expected: CHOSEN }]],
  ["a backup changed under both reviews and not in the shared lines", formerBackup,
    [{ tier: "backup", now: { ...PICKS.backup, model: FORMER.model }, expected: PICKS.backup }]],
  ["a backup effort left to the shared line", both(formerBackup, editGate(BACKUP_EFFORT, "")),
    [{ tier: "backup", now: { ...PICKS.backup, model: FORMER.model }, expected: PICKS.backup }]],
  ["two reviews with different backups", (repo) => repo.write(GATE, repo.read(GATE)
    .replace(BACKUP_MODEL, `  fallback_model: ${FORMER.model}\n`)),
    [{ tier: "backup", now: null, expected: PICKS.backup }]],
  ["a model line left to a gate script with other defaults", both(formerScriptDefault,
    editGate(`routine:\n${tierLines(PICKS.routine)}`, "routine:\n  effort: \"xhigh\" # slow\n")),
    [{ tier: "routine", now: { ...FORMER, effort: "xhigh" }, expected: PICKS.routine }]],
  ["no gate file and a gate script with other defaults", both(formerScriptDefault, deleteGate),
    [{ tier: "routine", now: FORMER, expected: PICKS.routine }]],
  ["a saved choice with no gate file to hold it", both(deleteGate, (repo) => saveAnswers(repo, { deep: CHOSEN })),
    [{ tier: "deep", now: PICKS.deep, expected: CHOSEN }]],
  ["a value the gate refuses", editGate(`deep:\n  model: ${PICKS.deep.model}`, "deep:\n  model: Opus 5.6"),
    [{ tier: "deep", now: null, expected: PICKS.deep }]],
  ["a refused shared backup line that no review uses",
    editGate(`fallback:\n  model: ${PICKS.backup.model}`, "fallback:\n  model: Opus 5.5"),
    [{ tier: "backup", now: null, expected: PICKS.backup }]],
];

for (const [name, change, expected] of STATES) {
  test(`--review-models on ${name}`, needsPython, async () => {
    const repo = await makeRepo(change, "review-models-");
    const { differ, picks } = statusOf(repo.at("."));
    assert.deepEqual(differ, expected);
    assert.deepEqual(picks.map(({ tier, model, effort }) => [tier, { model, effort }]), Object.entries(PICKS));
  });
}

test("--review-models on a folder with no setup gives the picks and nothing to settle", needsPython, () => {
  const folder = mkdtempSync(join(tmpdir(), "review-models-"));
  try {
    const { picks, saved, used, differ } = statusOf(folder);
    assert.equal(picks.length, 3);
    assert.deepEqual({ saved, used, differ }, { saved: null, used: null, differ: [] });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a project without CI reviews gets no gate file, and one left behind settles nothing", needsPython, async () => {
  const answers = answersWith(null);
  Object.assign(answers.advanced, { aiReview: false, deepEscalation: false });
  const { files } = await bindResult(answers);
  assert.equal(new Map(files).has(GATE), false);
  const repo = await makeRepo((made) => {
    boundBefore(made);
    made.write(ANSWERS, JSON.stringify(answers));
  }, "review-models-");
  assert.deepEqual(statusOf(repo.at(".")).differ, []);
});

// The gate file with the four lines of each review that the update skill writes before an update.
const holding = (gate, { backup, ...reviews }) => Object.entries(reviews).reduce(
  (text, [tier, choice]) => text.replace(
    new RegExp(`^${tier}:\\n(?:  .*\\n)+`, "m"),
    reviewSection(tier, choice, backup),
  ),
  gate,
);
const everyReview = (choice) => ({ routine: choice, deep: choice, backup: choice });

// A repo bound while every pick was the former one, in the gate file and the gate script.
const boundOnFormer = (repo) => {
  const { files } = repo.pristine;
  files[GATE] = holding(files[GATE], everyReview(FORMER))
    .replace(`fallback:\n${tierLines(PICKS.backup)}`, `fallback:\n${tierLines(FORMER)}`);
  repo.write(GATE, files[GATE]);
  formerScriptDefault(repo);
  files[GATE_SCRIPT] = repo.read(GATE_SCRIPT);
};
const holdModels = (models) => (repo) => repo.write(GATE, holding(repo.read(GATE), models));
const save = (reviewModels) => (repo) => saveAnswers(repo, reviewModels);

const UPDATES = [
  ["moves a project with no choice to the new picks", boundOnFormer, PICKS],
  ["keeps a former pick the project saved", both(boundOnFormer, save({ routine: FORMER })),
    { ...PICKS, routine: FORMER }],
  ["moves models changed by hand to the picks written before it",
    both(boundOnFormer, holdModels(everyReview(CHOSEN)), holdModels(PICKS)), PICKS],
  ["keeps models changed by hand, once saved and written before it",
    both(boundOnFormer, holdModels(everyReview(CHOSEN)), save(everyReview(CHOSEN))), everyReview(CHOSEN)],
  ["keeps a model that came from the gate script, once saved and written before it",
    both(boundOnFormer, editGate(`routine:\n${tierLines(FORMER)}`, "routine:\n"),
      holdModels({ ...PICKS, routine: FORMER }), save({ routine: FORMER })), { ...PICKS, routine: FORMER }],
];

for (const [name, change, expected] of UPDATES) {
  test(`an update ${name}`, needsPython, async () => {
    const { repo, out } = await update(change);
    assert.deepEqual(out.conflict, []);
    const { routine, deep, backup } = expected;
    const { used, differ } = statusOf(repo.at("."));
    assert.deepEqual(used, { routine, deep, routineBackup: backup, deepBackup: backup });
    assert.deepEqual(differ, []);
    assert.ok(repo.read(TIERS).includes(`\`${routine.model}\` at ${routine.effort} effort`), "the rules");
  });
}

test("an update leaves a deleted gate file deleted, and the saved models go in after it", needsPython, async () => {
  const { repo, out } = await update(both(boundOnFormer, deleteGate, save({ routine: FORMER })));
  assert.deepEqual([out.conflict, repo.peek(GATE)], [[], null]);
  assert.deepEqual(statusOf(repo.at(".")).differ, [{ tier: "routine", now: PICKS.routine, expected: FORMER }]);
  repo.write(GATE, reviewSection("routine", FORMER, PICKS.backup) + reviewSection("deep", PICKS.deep, PICKS.backup));
  assert.deepEqual(statusOf(repo.at(".")).differ, []);
});
