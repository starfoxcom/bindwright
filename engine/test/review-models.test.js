// The CI review models: the project's own choice reaches the gate file and the rules, an update
// keeps it, and --review-models says what changed since the last one. Both engines agree.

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
    const fallback = `  fallback_model: ${backup.model}\n  fallback_effort: ${backup.effort}\n`;
    for (const [tier, choice] of [["routine", routine], ["deep", deep]]) {
      const section = `${tier}:\n${tierLines(choice)}  max_turns: 120\n${fallback}`;
      assert.ok(files.get(GATE).includes(section), `${tier} in the gate file`);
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

const STATES = [
  ["a repo on today's picks", () => {}, { moved: [], own: [] }],
  ["a pick that changed since the last update", boundBefore,
    { moved: [{ tier: "routine", from: FORMER, to: PICKS.routine }], own: [] }],
  ["a model changed by hand", (repo) => repo.write(GATE, withTier(repo.read(GATE), "deep", CHOSEN)),
    { moved: [], own: [{ tier: "deep", ...CHOSEN }] }],
  ["a former pick the project chose to keep", (repo) => {
    boundBefore(repo);
    saveAnswers(repo, { routine: FORMER });
  }, { moved: [], own: [] }],
  ["two tiers with different backups", (repo) => repo.write(GATE, repo.read(GATE)
    .replace(`fallback_model: ${PICKS.backup.model}`, `fallback_model: ${FORMER.model}`)), { moved: [], own: [] }],
];

for (const [name, change, expected] of STATES) {
  test(`--review-models on ${name}`, needsPython, async () => {
    const repo = await makeRepo(change, "review-models-");
    const { moved, own, picks } = statusOf(repo.at("."));
    assert.deepEqual({ moved, own }, expected);
    assert.deepEqual(picks.map(({ tier, model, effort }) => [tier, { model, effort }]), Object.entries(PICKS));
  });
}

test("--review-models on a folder with no setup gives the picks and nothing to settle", needsPython, () => {
  const folder = mkdtempSync(join(tmpdir(), "review-models-"));
  try {
    const { picks, saved, used, moved, own } = statusOf(folder);
    assert.equal(picks.length, 3);
    assert.deepEqual({ saved, used, moved, own }, { saved: null, used: null, moved: [], own: [] });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a project without CI reviews gets no gate file and nothing to settle", needsPython, async () => {
  const answers = answersWith(null);
  Object.assign(answers.advanced, { aiReview: false, deepEscalation: false });
  const { files } = await bindResult(answers);
  assert.equal(new Map(files).has(GATE), false);
  const repo = await makeRepo((made) => {
    rmSync(made.at(GATE));
    delete made.pristine.files[GATE];
  }, "review-models-");
  const { moved, own } = statusOf(repo.at("."));
  assert.deepEqual({ moved, own }, { moved: [], own: [] });
});

const UPDATES = [
  ["moves a project with no choice to the new pick", boundBefore, PICKS.routine],
  ["keeps a former pick the project saved", (repo) => {
    boundBefore(repo);
    saveAnswers(repo, { routine: FORMER });
  }, FORMER],
  ["keeps a model changed by hand once it is saved, with no clash", (repo) => {
    boundBefore(repo);
    repo.write(GATE, withTier(repo.pristine.files[GATE].replace(tierLines(FORMER), tierLines(PICKS.routine)),
      "routine", CHOSEN));
    saveAnswers(repo, { routine: CHOSEN });
  }, CHOSEN],
];

for (const [name, change, expected] of UPDATES) {
  test(`an update ${name}`, needsPython, async () => {
    const { repo, out } = await update(change);
    assert.deepEqual(out.conflict, []);
    assert.ok(repo.read(GATE).includes(`routine:\n${tierLines(expected)}`), "the gate file");
    assert.ok(repo.read(TIERS).includes(`\`${expected.model}\` at ${expected.effort} effort`), "the rules");
  });
}
