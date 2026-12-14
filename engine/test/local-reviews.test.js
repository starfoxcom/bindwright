import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  firstRoundAt,
  localRoundsFor,
  readRounds,
  recordRound,
  reviewLogFile,
} from "../../helper/hooks/local-reviews.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "helper", "hooks", "local-reviews.mjs");
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const OLD_HEAD = "fedcba9876543210fedcba9876543210fedcba98";
const NEW_HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BRANCH = "feature/local-review";
const NOW = new Date("2026-12-01T10:00:00.000Z");

// The ISO time of minute `minute` past 10:00 UTC on 2026-12-01.
const minutes = (minute) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

// A temp folder that is a git repo, removed after `run`.
async function inRepo(run) {
  const root = mkdtempSync(join(tmpdir(), "bw-local-reviews-"));
  try {
    assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const RECORD_ROWS = [
  ["good input is recorded", {}, null],
  ["a branch of 255 characters is recorded", { branch: "a".repeat(255) }, null],
  ["a head shorter than 40 characters", { head: HEAD.slice(1) }, "head must be"],
  ["a head in upper case", { head: HEAD.toUpperCase() }, "head must be"],
  ["a routine verdict other than green or red", { routine: "amber" }, "routine and deep"],
  ["a deep verdict other than green or red", { deep: "" }, "routine and deep"],
  ["an empty branch", { branch: "" }, "must not be empty"],
  ["a branch with a space", { branch: "my branch" }, "space or a control"],
  ["a branch with a control character", { branch: "a\tb" }, "space or a control"],
  ["a branch that starts with a dash", { branch: "-main" }, "starts with a dash"],
  ["a branch of 256 characters", { branch: "a".repeat(256) }, "longer than 255"],
];

for (const [name, change, error] of RECORD_ROWS) {
  test(`recordRound: ${name}`, () => inRepo(async (root) => {
    const fields = { branch: BRANCH, head: HEAD, routine: "green", deep: "red", ...change };
    const result = recordRound(root, { ...fields, now: NOW });
    if (error === null) {
      assert.deepEqual(result, { v: 1, at: NOW.toISOString(), ...fields });
      assert.deepEqual(readRounds(root), [result]);
      return;
    }
    assert.match(result.error, new RegExp(error));
    assert.deepEqual(readRounds(root), []);
  }));
}

test("the log lives inside the repo's .git folder", () => inRepo((root) => {
  assert.match(reviewLogFile(root), /[\\/]\.git[\\/]bindwright[\\/]local-reviews\.jsonl$/);
}));

test("readRounds is [] when no round was ever recorded", () => inRepo((root) => {
  assert.deepEqual(readRounds(root), []);
}));

const good = { v: 1, at: minutes(1), branch: BRANCH, head: HEAD, routine: "green", deep: "green" };
const JUNK_ROWS = [
  ["a line that is not JSON", "{oops"],
  ["a version other than 1", JSON.stringify({ ...good, v: 2 })],
  ["a head that is not a commit id", JSON.stringify({ ...good, head: "xyz" })],
  ["a head that is a list holding a commit id", JSON.stringify({ ...good, head: [HEAD] })],
  ["a verdict other than green or red", JSON.stringify({ ...good, deep: "amber" })],
  ["a time that is not a date", JSON.stringify({ ...good, at: "soon" })],
  ["a bare number", "5"],
];

for (const [name, junk] of JUNK_ROWS) {
  test(`readRounds skips ${name}`, () => inRepo((root) => {
    const file = reviewLogFile(root);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(good)}\n${junk}\n${JSON.stringify(good)}\n`);
    assert.deepEqual(readRounds(root), [good, good]);
  }));
}

const round = (branch, head, minute, routine = "green", deep = "green") => ({
  v: 1, at: minutes(minute), branch, head, routine, deep,
});
const merged = (branch, head, minute, number = 1) => ({
  number, headRefName: branch, headRefOid: head, mergedAt: minutes(minute),
});

// Each row: the PRs, the logged rounds, the PR to count (an index into prs) and its expected rounds.
const ROUNDS_ROWS = [
  [
    "head matches: the branch's rounds, oldest first, each as [routine, deep]",
    [merged(BRANCH, HEAD, 20)],
    [round(BRANCH, HEAD, 12, "green", "red"), round("other", HEAD, 11), round(BRANCH, HEAD, 10, "red", "green")],
    0,
    [["red", "green"], ["green", "red"]],
  ],
  [
    "head not recorded: no rounds",
    [merged(BRANCH, HEAD, 20)],
    [round(BRANCH, OLD_HEAD, 10)],
    0,
    [],
  ],
  [
    "a later round on another head is not the PR's",
    [merged(BRANCH, HEAD, 20)],
    [round(BRANCH, HEAD, 10), round(BRANCH, NEW_HEAD, 30, "red", "red")],
    0,
    [["green", "green"]],
  ],
  [
    "a clock ahead of GitHub's: the head round recorded after the merge time still counts",
    [merged(BRANCH, HEAD, 20)],
    [round(BRANCH, OLD_HEAD, 21, "red", "red"), round(BRANCH, HEAD, 22)],
    0,
    [["red", "red"], ["green", "green"]],
  ],
  [
    "a merge in the same second as the head round, its time cut to whole seconds",
    [{ number: 1, headRefName: BRANCH, headRefOid: HEAD, mergedAt: "2026-12-01T10:00:01Z" }],
    [{ ...round(BRANCH, HEAD, 0), at: "2026-12-01T10:00:01.700Z" }],
    0,
    [["green", "green"]],
  ],
  [
    "a clock ahead of GitHub's on a reused branch name: the earlier head's rounds stay its own",
    [merged(BRANCH, OLD_HEAD, 20, 1), merged(BRANCH, HEAD, 40, 2)],
    [round(BRANCH, OLD_HEAD, 25, "red", "red"), round(BRANCH, OLD_HEAD, 26), round(BRANCH, HEAD, 45)],
    1,
    [["green", "green"]],
  ],
  [
    "a reused branch name starts after the earlier merge",
    [merged(BRANCH, OLD_HEAD, 20, 1), merged(BRANCH, HEAD, 40, 2)],
    [round(BRANCH, OLD_HEAD, 10, "red", "red"), round(BRANCH, HEAD, 30)],
    1,
    [["green", "green"]],
  ],
  [
    "the earlier PR of a reused branch name keeps its own rounds",
    [merged(BRANCH, OLD_HEAD, 20, 1), merged(BRANCH, HEAD, 40, 2)],
    [round(BRANCH, OLD_HEAD, 10, "red", "red"), round(BRANCH, HEAD, 30)],
    0,
    [["red", "red"]],
  ],
  [
    "a reused branch name whose later PR has no round on its head: no rounds",
    [merged(BRANCH, OLD_HEAD, 20, 1), merged(BRANCH, HEAD, 40, 2)],
    [round(BRANCH, OLD_HEAD, 10), round(BRANCH, OLD_HEAD, 30)],
    1,
    [],
  ],
  [
    "a PR without a merge time: no rounds",
    [{ number: 1, headRefName: BRANCH, headRefOid: HEAD, mergedAt: null }],
    [round(BRANCH, HEAD, 10)],
    0,
    [],
  ],
];

for (const [name, prs, rounds, index, expected] of ROUNDS_ROWS) {
  test(`localRoundsFor: ${name}`, () => {
    assert.deepEqual(localRoundsFor(prs, rounds)(prs[index]), expected);
  });
}

test("localRoundsFor: a reused branch name starts after an earlier send's merge", () => {
  const later = merged(BRANCH, HEAD, 40, 2);
  const rounds = [round(BRANCH, OLD_HEAD, 10, "red", "red"), round(BRANCH, HEAD, 30)];
  const { headRefName, headRefOid, mergedAt } = merged(BRANCH, OLD_HEAD, 20, 1);
  const earlier = [{ headRefName, headRefOid, mergedAt }];
  assert.deepEqual(localRoundsFor([later], rounds, earlier)(later), [["green", "green"]]);
});

const FIRST_ROWS = [
  ["no rounds: null", [], null],
  ["the earliest round's time", [round(BRANCH, HEAD, 30), round(BRANCH, HEAD, 10)], minutes(10)],
];

for (const [name, rounds, expected] of FIRST_ROWS) {
  test(`firstRoundAt: ${name}`, () => {
    assert.equal(firstRoundAt(rounds), expected);
  });
}

// Runs the CLI in a repo and returns its exit code and parsed output.
function runCli(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { status: result.status, output: JSON.parse(result.stdout) };
}

const CLI_ROWS = [
  [
    "record prints the round and exits 0",
    (root) => ["record", root, "--branch", BRANCH, "--head", HEAD, "--routine", "green", "--deep", "red"],
    0,
    (output) => assert.equal(output.branch, BRANCH),
  ],
  [
    "a bad head prints an error and exits 1",
    (root) => ["record", root, "--branch", BRANCH, "--head", "xyz", "--routine", "green", "--deep", "red"],
    1,
    (output) => assert.match(output.error, /head must be/),
  ],
  [
    "a command other than record prints usage and exits 1",
    () => ["list"],
    1,
    (output) => assert.match(output.error, /^usage: record/),
  ],
];

for (const [name, argsFor, status, check] of CLI_ROWS) {
  test(`CLI: ${name}`, () => inRepo((root) => {
    const result = runCli(argsFor(root));
    assert.equal(result.status, status);
    check(result.output);
  }));
}

test("CLI record writes the round that readRounds then returns", () => inRepo((root) => {
  runCli(["record", root, "--branch", BRANCH, "--head", HEAD, "--routine", "red", "--deep", "green"]);
  appendFileSync(reviewLogFile(root), "not a round\n");
  const rounds = readRounds(root);
  assert.equal(rounds.length, 1);
  assert.deepEqual([rounds[0].routine, rounds[0].deep], ["red", "green"]);
}));
