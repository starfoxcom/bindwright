// A bound project gets the review gate this repo runs: bound with this repo's
// own choices, the workflows and the gate's scripts come out byte for byte as
// the live copies, and the settings file holds the gate's defaults but the
// check folder. Other choices flip only the two switches they map to.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { bind } from "../bind.js";
import { defaults } from "../model.js";
import { python } from "./python.js";

const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(engine, "..");
const live = (p) => readFileSync(join(repo, p), "utf8").replace(/\r\n/g, "\n");
const readFile = async (p) => readFileSync(join(repo, p), "utf8");
const coreFiles = JSON.parse(readFileSync(join(engine, "core-files.json"), "utf8"));
const bound = (answers) => bind(answers, { readFile, coreFiles, year: 2026 });

const SHIPPED = [
  ".github/workflows/claude-code-review.yml",
  ".github/workflows/claude.yml",
  ".github/scripts/review_gate.py",
  ".github/scripts/setup-review-gate.sh",
  ".github/scripts/set-review-tokens.sh",
  ".github/scripts/pin_check.py",
  ".github/scripts/pick_account.py",
  ".github/workflows/pin-check.yml",
];
const GATE_FILES = [...SHIPPED, ".github/review-gate.yml", ".github/review-guide.md", "REVIEW.md"];

// This repo's own choices: Gitflow on main and develop, both review tiers,
// automatic escalation and the attribution guard.
const OWN = defaults({ team: true });

// The settings as the gate reads them, from the gate script itself.
function settings(text) {
  const dir = mkdtempSync(join(tmpdir(), "bw-gate-"));
  try {
    const file = join(dir, "review-gate.yml");
    writeFileSync(file, text);
    const r = spawnSync(python, ["-I", join(repo, ".github", "scripts", "review_gate.py"), "settings", "--file", file],
      { encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A workflow change lands on main first and its template joins the cascade PR
// into develop, so only on a PR into main may a live workflow lead its template.
const leadsTemplate = (path) =>
  process.env.GITHUB_BASE_REF === "main" && path.startsWith(".github/workflows/");

test("this repo's choices bind the live workflows and scripts byte for byte", async () => {
  const out = await bound(OWN);
  for (const path of SHIPPED) {
    if (!leadsTemplate(path)) assert.equal(out.get(path), live(path), path);
  }
});

// The file's header tells a reader which values differ from the gate's defaults, so deleting a
// line never surprises them: each key whose value differs must appear in the leading comment block.
function unnamedInHeader(text) {
  const header = text.split("\n").filter((line, i, all) => all.slice(0, i + 1).every((l) => l.startsWith("#"))).join("\n");
  const known = new Set(settings("").split("\n"));
  return settings(text).split("\n").filter((l) => l && !known.has(l))
    .map((line) => line.split("=")[0].replace("_", ".")).filter((key) => !header.includes(key));
}

// Every default but the check folder, which names the folder setup ships its own check into.
test("the bound settings hold the gate's defaults, and the header names each that differs", { skip: !python && "needs Python 3.8+" }, async () => {
  const text = (await bound(OWN)).get(".github/review-gate.yml");
  assert.equal(settings(text), settings("").replace("prescreen_dir=", "prescreen_dir=.github/review-checks"));
  assert.deepEqual(unnamedInHeader(text), []);
});

test("the escalation and attribution choices map to the two switches, and the header names them", { skip: !python && "needs Python 3.8+" }, async () => {
  const own = settings((await bound(OWN)).get(".github/review-gate.yml"));
  const off = structuredClone(OWN);
  off.advanced = { ...off.advanced, deepEscalation: false, attributionGuard: false };
  const text = (await bound(off)).get(".github/review-gate.yml");
  const flipped = own.replace("prescreen_attribution=on", "prescreen_attribution=off").replace("escalate_auto=on", "escalate_auto=off");
  assert.notEqual(flipped, own);
  assert.equal(settings(text), flipped);
  assert.deepEqual(unnamedInHeader(text), []);
});

// A local review reads REVIEW.md from the default branch, so it must reach the guide the CI review follows.
test("REVIEW.md sends a local review to the CI review's guide", async () => {
  assert.match((await bound(OWN)).get("REVIEW.md"), /read `\.github\/review-guide\.md`/);
});

// The pre-screen keeps its own copy of the gate's always-reviewed list: a file the gate forces a
// review of must never be filed for the reviewer as low-risk docs to scan.
test("the routine pre-screen reads in full every file the gate always reviews", async () => {
  const gate = live(".github/scripts/review_gate.py").match(/ALWAYS_REVIEWED = re\.compile\(r"([^"]*)"\s*r"([^"]*)"/);
  const review = (await bound(OWN)).get(".github/workflows/claude-code-review.yml");
  const arch = review.match(/ARCH = re\.compile\(r'([^']*)'/);
  const always = new RegExp(gate[1] + gate[2], "i");
  const read = new RegExp(arch[1], "i");
  const samples = [".github/scripts/x.py", ".github/review-guide.md", ".claude/rules/a.md", "a/.claude/x.md",
    "CLAUDE.md", "a/CLAUDE.local.md", "AGENTS.md", "REVIEW.md", "docs/Review.MD"];
  for (const path of samples) {
    assert.match(path, always, `the gate no longer always reviews ${path}: update this list`);
    assert.match(path, read, path);
  }
});

test("the guide names the project and follows the escalation choice", async () => {
  const guide = (await bound(OWN)).get(".github/review-guide.md");
  assert.match(guide, /\*\*my-project\*\*/);
  assert.match(guide, /## Also escalate when the diff includes/);
  const off = structuredClone(OWN);
  off.advanced = { ...off.advanced, deepEscalation: false };
  const manual = (await bound(off)).get(".github/review-guide.md");
  assert.doesNotMatch(manual, /## Also escalate when the diff includes/);
  assert.match(manual, /Automatic escalation is off/);
});

// The rules lens names files a CI review can read only when they are committed.
test("the guide gives the deep tier its lenses, the rules one only where the rules are committed", async () => {
  const rulesLens = /against this project's rules in `CLAUDE\.md` and `\.claude\/rules\/`/;
  const guide = (await bound(OWN)).get(".github/review-guide.md");
  assert.match(guide, /## Deep review lenses/);
  assert.match(guide, rulesLens);
  const local = structuredClone(OWN);
  local.advanced = { ...local.advanced, localOnly: true };
  const localGuide = (await bound(local)).get(".github/review-guide.md");
  assert.match(localGuide, /## Deep review lenses/);
  assert.doesNotMatch(localGuide, rulesLens);
});

test("a trunk project's routine review runs on its one branch", async () => {
  const trunk = structuredClone(OWN);
  trunk.advanced = { ...trunk.advanced, branching: "trunk" };
  const review = (await bound(trunk)).get(".github/workflows/claude-code-review.yml");
  assert.match(review, /^ {4}branches: \[main\]$/m);
});

test("without AI review no gate file is bound", async () => {
  const none = structuredClone(OWN);
  none.advanced = { ...none.advanced, aiReview: false };
  const out = await bound(none);
  for (const path of GATE_FILES) assert.equal(out.has(path), false, path);
});
