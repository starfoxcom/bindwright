// The rules tell a project where a workflow change lands, and why, only as far as it holds there: no workflow
// files without GitHub Actions, and no review app without the AI review that runs in CI.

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

const HOSTS = [
  ["GitHub with the AI review", { codeHost: "github", githubApps: true, aiReview: true }],
  ["GitHub without it", { codeHost: "github", githubApps: true, aiReview: false }],
  ["GitHub without Actions", { codeHost: "github", githubApps: false, aiReview: false, deepEscalation: false }],
  ["another host", { codeHost: "other", aiReview: false, deepEscalation: false, tracker: "file" }],
];

test("a project reads only what holds for its own workflow files and review", async () => {
  for (const devIsDefault of [false, true]) {
    for (const [host, picked] of HOSTS) {
      const answers = defaults();
      Object.assign(answers.advanced, { branching: "gitflow", devIsDefault, ...picked });
      const files = await run(answers);
      const label = `${host}, devIsDefault ${devIsDefault}`;
      const [, section] = files.get(".claude/rules/releases.md").split("## Workflow file changes\n");
      const hasActions = picked.codeHost === "github" && picked.githubApps;
      assert.equal(section !== undefined, hasActions, label);
      const gitRule = files.get(".claude/rules/git.md");
      assert.equal(gitRule.includes(".github/workflows/"), hasActions && !devIsDefault, label);
      if (!hasActions) continue;
      assert.match(section, /from the copy on its default branch/, label);
      assert.equal(/review app|claude-code-review\.yml/.test(section), picked.aiReview, label);
      assert.doesNotMatch(section, /review check|fail(s|ed)? (that check|its review)/, label);
    }
  }
});
