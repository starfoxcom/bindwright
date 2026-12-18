// The commit message check each hook manager's template ships, run as the manager runs it,
// over the messages a session writes and the ones git writes itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PRECOMMIT = new URL("../../_core/project-template/precommit/", import.meta.url);
const read = (name) => readFileSync(new URL(name, PRECOMMIT), "utf8");
const pathOf = (name) => fileURLToPath(new URL(name, PRECOMMIT));

// The lefthook job's `run: |` block, dedented, with {1} as the message file's path.
function lefthookScript(file) {
  const lines = read("lefthook.yml.template").split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes("conventional-commits:"));
  const run = lines.findIndex((line, i) => i > start && line.trim() === "run: |");
  const indent = lines[run + 1].match(/^ */)[0].length;
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && line.match(/^ */)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join("\n").replaceAll("{1}", `'${file}'`);
}

// The JSON string on the template's commit message line that starts with `key`.
function quotedValue(template, key) {
  const line = read(template).split(/\r?\n/)
    .find((text) => text.trimStart().startsWith(key) && text.includes("Commit message must follow"));
  return JSON.parse(line.slice(line.indexOf('"', line.indexOf(":"))).replace(/,\s*$/, ""));
}

const MANAGERS = {
  lefthook: (file) => ["sh", ["-c", lefthookScript(file)]],
  husky: (file) => ["sh", [pathOf("husky-commit-msg.template"), file]],
  "simple-git-hooks": (file) => {
    const command = quotedValue("simple-git-hooks.json.template", '"commit-msg"');
    return ["sh", ["-c", command, "sh", file]];
  },
  // On Windows a bare `bash` on the PATH can be WSL's, which cannot read this file's path, so the
  // entry's script runs under the same `sh` as the others.
  "pre-commit": (file) => {
    const entry = quotedValue("pre-commit-config.yaml.template", "entry:").replace(/^bash /, "sh ");
    return ["sh", ["-c", `${entry} "$1"`, "sh", file]];
  },
};

const CASES = [
  ["a conventional subject", "feat(page): add the install button\n", true],
  ["a subject with no scope", "fix: keep the queue\n", true],
  ["a subject with a body", "fix(engine): keep the merge base\n\nThe base was read from the wrong ref.\n", true],
  ["git's merge message", "Merge remote-tracking branch 'origin/develop' into feature/x\n", true],
  ["git's merge message with conflicts", "Merge branch 'develop' into feature/x\n\n# Conflicts:\n#\tREADME.md\n", true],
  ["git's revert message", 'Revert "feat(page): add the install button"\n\nThis reverts commit 1234567.\n', true],
  ["a fixup commit", "fixup! fix(engine): keep the merge base\n", true],
  ["comment lines before the subject", "# Please enter the commit message\nchore(hooks): test a good message\n", true],
  ["a whitespace-only line before the subject", " \t\nfeat(page): add the button\n", true],
  ["a message saved with CRLF line endings", "\r\nfeat(page): add the button\r\n", true],
  ["a breaking change", "feat!: drop the flag\n", true],
  ["a breaking change with a scope", "fix(api)!: rename it\n", true],
  ["a subject with no type", "bad message\n", false],
  ["a type the rules do not list", "wip: stuff\n", false],
  ["a doubled breaking marker", "feat!!: x\n", false],
  ["a backslash in the scope", "fix(a\\b): x\n", false],
  ["a subject with no description", "feat(api): \n", false],
  ["a bad subject over a good body line", "WIP random stuff\n\nfix: tidy the thing\n", false],
  ["a subject over 72 characters", `docs: ${"x".repeat(73)}\n`, false],
  ["a subject of exactly 72 characters", `fix(engine): ${"x".repeat(59)}\n`, true],
  ["a subject 73 characters long with its prefix", `fix(engine): ${"x".repeat(60)}\n`, false],
  ["a merge message over 72 characters", `Merge pull request #1234 from owner/${"x".repeat(60)}\n`, true],
  ["a revert of a 72-character subject", `Revert "fix(engine): ${"x".repeat(59)}"\n`, true],
];

for (const [manager, command] of Object.entries(MANAGERS)) {
  test(`${manager} checks only the subject and lets git's own subjects through`, () => {
    const dir = mkdtempSync(join(tmpdir(), "commit-msg-"));
    try {
      for (const [name, message, passes] of CASES) {
        const file = join(dir, "COMMIT_EDITMSG").replaceAll("\\", "/");
        writeFileSync(file, message);
        const [program, args] = command(file);
        let passed = true;
        try {
          execFileSync(program, args, { stdio: "ignore" });
        } catch {
          passed = false;
        }
        assert.equal(passed, passes, `${manager}: ${name}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
