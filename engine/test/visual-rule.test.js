// The rule for visual work and the list of screen signs it points at.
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

test("the visual rule and the screen signs it points at ship together or not at all", async () => {
  const a = defaults();
  let files = await run(a);
  assert.match(files.get(".claude/rules/visual.md"), /`screens\.md`/);
  assert.match(files.get(".claude/rules/screens.md"), /^---\npaths:\n/, "the signs load only with a screen's files");
  a.advanced.uiRule = false;
  files = await run(a);
  assert.ok(!files.has(".claude/rules/visual.md"));
  assert.ok(!files.has(".claude/rules/screens.md"));
});
