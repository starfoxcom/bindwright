import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "./quiet-git.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The arguments of the git grep command setup's credential step runs.
function commandArgs() {
  const skill = readFileSync(join(ROOT, "plugin/skills/setup/SKILL.md"), "utf8");
  const command = skill.match(/`git (grep -hoE [^`]+)`/);
  assert.ok(command, "setup's credential step gives the git grep command");
  return [...command[1].matchAll(/'([^']*)'|(\S+)/g)].map(([, quoted, bare]) => quoted ?? bare);
}

const TRACKED = {
  ".env.example": [
    "PORT=3000", "BOT_TOKEN=hidden-1", "# OPTIONAL_KEY=hidden-2",
    'export DATABASE_URL = "postgres://user:hidden-3@host/db"',
    'PRIVATE_KEY="-----BEGIN KEY-----', "hidden4abcDEF==", '-----END KEY-----"', "# a note = none",
  ],
  "apps/api/.env.sample": ["API_SECRET=hidden-5"],
  ".env.production.example": ["STAGE_KEY=hidden-6"],
  ".env.dist": ["DIST_KEY=hidden-7"],
  ".env.template": ["TEMPLATE_KEY=hidden-8"],
  "example.env": ["LEADING_KEY=hidden-9"],
  "env.example": ["DOTLESS_KEY=hidden-10"],
  ".env": ["LIVE_KEY=hidden-11"],
  ".env.local": ["LOCAL_KEY=hidden-12"],
};

test("setup's credential step lists the names in tracked env example files and no value", () => {
  const repo = mkdtempSync(join(tmpdir(), "env-names-"));
  try {
    const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-q");
    for (const [path, lines] of Object.entries(TRACKED)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), lines.join("\n") + "\n");
    }
    git("add", "-f", ".");
    writeFileSync(join(repo, "untracked.env.example"), "UNTRACKED_KEY=hidden-13\n");

    const listed = git(...commandArgs());
    assert.equal(listed.status, 0, listed.stderr);
    assert.doesNotMatch(listed.stdout, /hidden/);
    const names = listed.stdout.trim().split("\n").map((line) => line.match(/([A-Z0-9_]+)\s*=$/)[1]);
    assert.deepEqual(names.sort(), [
      "API_SECRET", "BOT_TOKEN", "DATABASE_URL", "DIST_KEY", "DOTLESS_KEY", "LEADING_KEY",
      "OPTIONAL_KEY", "PORT", "PRIVATE_KEY", "STAGE_KEY", "TEMPLATE_KEY",
    ]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
