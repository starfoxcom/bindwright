// The release rule gives a reason for where a workflow change lands that is true in the project it
// lands in: only a project whose AI review runs in CI has a review check to name.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bind } from "../bind.js";
import { defaults } from "../model.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readFile = async (p) => readFileSync(join(repo, p), "utf8");
const coreFiles = JSON.parse(readFileSync(join(repo, "engine", "core-files.json"), "utf8"));
const run = (answers) => bind(answers, { readFile, coreFiles, year: 2026 });

test("the release rule names the review only where the AI review runs in CI", async () => {
  for (const devIsDefault of [false, true]) {
    for (const aiReview of [false, true]) {
      const answers = defaults();
      Object.assign(answers.advanced, { branching: "gitflow", devIsDefault, aiReview });
      const rule = (await run(answers)).get(".claude/rules/releases.md");
      const section = rule.split("## Workflow file changes\n")[1];
      const label = `devIsDefault ${devIsDefault}, aiReview ${aiReview}`;
      assert.match(section, /from the copy on its default branch/, label);
      assert.equal(/review app/.test(section), aiReview, label);
      assert.equal(/`claude-code-review\.yml`[^\n]* fails its review/.test(section), aiReview, label);
      assert.doesNotMatch(section, /review check|fail that check/, label);
    }
  }
});
