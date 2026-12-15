// Which projects get one changelog file per pull request: those whose pull requests can be open
// side by side and whose changelog lives in the shared repo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { bind } from "../bind.js";
import { defaults } from "../model.js";
import { withoutGithub } from "./code-host.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readFile = async (p) => readFileSync(join(repo, p), "utf8");
const coreFiles = JSON.parse(readFileSync(join(repo, "engine", "core-files.json"), "utf8"));

function versioned(answers, extra = {}) {
  Object.assign(answers.advanced, { versioning: "semver" }, extra);
  return answers;
}

const ROWS = [
  ["versioned, on GitHub", versioned(defaults()), true],
  ["versioned, on another host", versioned(withoutGithub(defaults(), "other")), true],
  ["not versioned", defaults(), false],
  ["assistant files on this computer", versioned(defaults(), { localOnly: true }), false],
  ["code only on this computer", versioned(withoutGithub(defaults(), "local")), false],
];

test("the changelog fragments ship only where pull requests share the changelog", async () => {
  for (const [name, answers, shipped] of ROWS) {
    const files = await bind(answers, { readFile, coreFiles, year: 2026 });
    assert.equal(files.has("changelog.d/README.md"), shipped, name);
    assert.equal(files.has(".github/scripts/changelog_compile.py"), shipped, name);
    const notes = files.get(".bindwright/incoming/CHANGELOG.md");
    assert.equal(notes.includes("changelog.d/"), shipped, name);
    assert.equal(notes.includes("Add entries under `[Unreleased]`"), !shipped, name);
  }
});

test("a project that keeps no changelog gets none, and no text points at one", async () => {
  const answers = versioned(defaults(), { changelog: false, tracker: "file" });
  const files = await bind(answers, { readFile, coreFiles, year: 2026 });
  assert.equal(files.has(".bindwright/incoming/CHANGELOG.md"), false);
  // A rule's `paths:` header only names files that load it, so the text below the header counts.
  const body = (text) => text.replace(/^---\n[\s\S]*?\n---\n/, "");
  const pointing = [...files].filter(([path, text]) => path.endsWith(".md")
    && /changelog\.d|changelog_compile|added to `CHANGELOG\.md`/.test(body(text))).map(([path]) => path);
  assert.deepEqual(pointing, []);
  assert.match(files.get(".claude/skills/close-session/SKILL.md"), /A finished item is deleted here\.\n/);
});
