// The roadmap a project picks at setup: ROADMAP.md, the rule that keeps the issues in step with it, and
// the session steps that read it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bind, STAGING } from "../bind.js";
import { defaults } from "../model.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readFile = async (p) => readFileSync(join(repo, p), "utf8");
const coreFiles = JSON.parse(readFileSync(join(repo, "engine", "core-files.json"), "utf8"));
const run = (answers) => bind(answers, { readFile, coreFiles, year: 2026 });

test("a roadmap ships its file, its rule and its session steps, and nothing of it ships without one", async () => {
  const SECTION = "## Roadmap\n";
  const SKILLS = ["start-session", "close-session"].map((name) => `.claude/skills/${name}/SKILL.md`);
  const without = await run(defaults());
  assert.ok(!without.has(`${STAGING}ROADMAP.md`));
  assert.ok(!without.get(".claude/rules/tracker.md").includes("ROADMAP.md"));
  for (const skill of SKILLS) assert.ok(!without.get(skill).includes("ROADMAP.md` "), skill);

  for (const board of [null, "owner/6"]) {
    const a = defaults();
    a.advanced.roadmap = true;
    a.advanced.trackerProject = board;
    const files = await run(a);
    for (const [path, text] of files) assert.ok(!text.includes("TOGGLE:roadmap"), path);
    // Staged, so a ROADMAP.md the repo already has is merged and never replaced.
    assert.ok(files.has(`${STAGING}ROADMAP.md`) && !files.has("ROADMAP.md"));
    const rule = files.get(".claude/rules/tracker.md");
    assert.ok(rule.includes(SECTION));
    assert.equal(rule.includes("updateProjectV2ItemPosition"), board !== null, "only a board has an order to keep");
    assert.ok(files.get(`${STAGING}CLAUDE.md`).includes("ROADMAP.md"));
    for (const skill of SKILLS) assert.ok(files.get(skill).includes("tracker.md` § Roadmap"), skill);
  }
});
