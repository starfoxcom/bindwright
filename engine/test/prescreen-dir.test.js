// Both review tiers find Bindwright's template check in prescreen.dir through a git pathspec, so a
// folder written with a trailing slash finds the same file. Each case runs on a throwaway repo.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import "./quiet-git.js";

const ROOT = new URL("../../", import.meta.url);
const WORKFLOWS = [".github/workflows/claude-code-review.yml", ".github/workflows/claude.yml"];
const LOOKUP = /git archive "\$GATE_SHA" -- "(\$PRESCREEN_DIR\/bindwright_templates\.py)"/;
const FOLDERS = [".github/review-checks", ".github/review-checks/", ".github/review-checks//"];

const root = mkdtempSync(join(tmpdir(), "prescreen-dir-"));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
mkdirSync(repo);
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

git("init", "-q");
mkdirSync(join(repo, ".github", "review-checks"), { recursive: true });
writeFileSync(join(repo, ".github", "review-checks", "bindwright_templates.py"), "print('check')\n");
git("add", ".");
git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "check");

for (const workflow of WORKFLOWS) {
  const pathspec = readFileSync(new URL(workflow, ROOT), "utf8").match(LOOKUP)?.[1];
  for (const folder of FOLDERS) {
    test(`${workflow} finds the template check in prescreen.dir "${folder}"`, () => {
      assert.ok(pathspec, `${workflow} has no git archive lookup of the template check`);
      // Extracted as the workflows do, so the check never reads tar's own listing text.
      const archive = execFileSync("git", ["-C", repo, "archive", "HEAD", "--",
        pathspec.replace("$PRESCREEN_DIR", folder)]);
      const out = mkdtempSync(join(root, "out-"));
      execFileSync("tar", ["-x", "-f", "-"], { cwd: out, input: archive });
      assert.ok(existsSync(join(out, ".github", "review-checks", "bindwright_templates.py")));
    });
  }
}
