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
  ["a missing PR number", { pr: undefined }, "pr must be"],
  ["a PR number given as text", { pr: "7" }, "pr must be"],
  ["a PR number that is not a whole number", { pr: 1.5 }, "pr must be"],
  ["a PR number of zero", { pr: 0 }, "pr must be"],
  ["a PR number below zero", { pr: -1 }, "pr must be"],
  ["a PR number past the safe integers", { pr: 2 ** 53 }, "pr must be"],
];

for (const [name, change, error] of RECORD_ROWS) {
  test(`recordRound: ${name}`, () => inRepo(async (root) => {
    const fields = { pr: 7, branch: BRANCH, head: HEAD, routine: "green", deep: "red", ...change };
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

const good = { v: 1, at: minutes(1), pr: 7, branch: BRANCH, head: HEAD, routine: "green", deep: "green" };
const JUNK_ROWS = [
  ["a line that is not JSON", "{oops"],
  ["a version other than 1", JSON.stringify({ ...good, v: 2 })],
  ["a head that is not a commit id", JSON.stringify({ ...good, head: "xyz" })],
  ["a head that is a list holding a commit id", JSON.stringify({ ...good, head: [HEAD] })],
  ["a verdict other than green or red", JSON.stringify({ ...good, deep: "amber" })],
  ["a time that is not a date", JSON.stringify({ ...good, at: "soon" })],
  ["a round with no PR number", JSON.stringify({ ...good, pr: undefined })],
  ["a round whose PR number is text", JSON.stringify({ ...good, pr: "7" })],
  ["a round whose PR number is not a whole number", JSON.stringify({ ...good, pr: 1.5 })],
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

// A logged round for PR `pr` on `head`, `minute` past 10:00 UTC on the test day.
const round = (pr, head, minute, routine = "green", deep = "green", branch = BRANCH) => ({
  v: 1, at: minutes(minute), pr, branch, head, routine, deep,
});
// A merged PR as counts.mjs lists it: its number, head commit and merge time.
const merged = (number) => ({ number, headRefOid: HEAD, mergedAt: minutes(20) });

// Each row: the PRs, the logged rounds, the PR to count (an index into prs) and its expected rounds.
const ROUNDS_ROWS = [
  [
    "a PR's own rounds, in log order, each as [routine, deep]",
    [merged(1)],
    [round(1, HEAD, 10, "red", "green"), round(2, HEAD, 11), round(1, HEAD, 12, "green", "red")],
    0,
    [["red", "green"], ["green", "red"]],
  ],
  [
    "rounds on an earlier head of the PR still count",
    [merged(1)],
    [round(1, OLD_HEAD, 10, "red", "red"), round(1, HEAD, 11)],
    0,
    [["red", "red"], ["green", "green"]],
  ],
  [
    "two PRs at the same head commit: the first gets only its own rounds",
    [merged(1), merged(2)],
    [round(1, HEAD, 10, "red", "red"), round(2, HEAD, 11), round(1, HEAD, 12)],
    0,
    [["red", "red"], ["green", "green"]],
  ],
  [
    "two PRs at the same head commit: the second gets only its own rounds",
    [merged(1), merged(2)],
    [round(1, HEAD, 10, "red", "red"), round(2, HEAD, 11), round(1, HEAD, 12)],
    1,
    [["green", "green"]],
  ],
  [
    "a round for another PR number is ignored",
    [merged(1)],
    [round(2, HEAD, 10, "red", "red")],
    0,
    [],
  ],
  [
    "a PR with no rounds gets none",
    [merged(3)],
    [round(1, HEAD, 10), round(2, HEAD, 11)],
    0,
    [],
  ],
  [
    "rounds are matched by PR number, not by branch name",
    [merged(1)],
    [round(1, HEAD, 10, "red", "green", "other/branch")],
    0,
    [["red", "green"]],
  ],
];

for (const [name, prs, rounds, index, expected] of ROUNDS_ROWS) {
  test(`localRoundsFor: ${name}`, () => {
    assert.deepEqual(localRoundsFor(rounds)(prs[index]), expected);
  });
}

const FIRST_ROWS = [
  ["no rounds: null", [], null],
  ["the earliest round's time", [round(1, HEAD, 30), round(1, HEAD, 10)], minutes(10)],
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

// The `record` arguments for a valid round, with `changes` replacing flags; a flag set to undefined is left out.
const recordArgs = (root, changes = {}) => {
  const flags = {
    "--pr": "7", "--branch": BRANCH, "--head": HEAD, "--routine": "green", "--deep": "red", ...changes,
  };
  const pairs = Object.entries(flags).filter(([, value]) => value !== undefined);
  return ["record", root, ...pairs.flat()];
};

const CLI_ROWS = [
  [
    "record prints the round and exits 0",
    (root) => recordArgs(root),
    0,
    (output) => {
      assert.equal(output.pr, 7);
      assert.equal(output.branch, BRANCH);
    },
  ],
  [
    "a bad head prints an error and exits 1",
    (root) => recordArgs(root, { "--head": "xyz" }),
    1,
    (output) => assert.match(output.error, /head must be/),
  ],
  [
    "a missing --pr prints an error and exits 1",
    (root) => recordArgs(root, { "--pr": undefined }),
    1,
    (output) => assert.match(output.error, /pr must be/),
  ],
  [
    "a --pr that is not a whole number prints an error and exits 1",
    (root) => recordArgs(root, { "--pr": "1.5" }),
    1,
    (output) => assert.match(output.error, /pr must be/),
  ],
  [
    "a --pr that is a word prints an error and exits 1",
    (root) => recordArgs(root, { "--pr": "abc" }),
    1,
    (output) => assert.match(output.error, /pr must be/),
  ],
  [
    "a command other than record prints usage and exits 1",
    () => ["list"],
    1,
    (output) => assert.match(output.error, /^usage: record/),
  ],
  [
    "a flag given twice prints usage and exits 1",
    (root) => [...recordArgs(root), "--deep", "green"],
    1,
    (output) => assert.match(output.error, /^usage: record/),
  ],
  [
    "an unknown flag prints usage and exits 1",
    (root) => [...recordArgs(root), "--foo", "bar"],
    1,
    (output) => assert.match(output.error, /^usage: record/),
  ],
  [
    "a stray argument after the flags prints usage and exits 1",
    (root) => [...recordArgs(root), "extra"],
    1,
    (output) => assert.match(output.error, /^usage: record/),
  ],
  [
    "a flag name without its dashes prints usage and exits 1",
    (root) => recordArgs(root, { "--pr": undefined, pr: "7" }),
    1,
    (output) => assert.match(output.error, /^usage: record/),
  ],
];

for (const [name, argsFor, status, check] of CLI_ROWS) {
  test(`CLI: ${name}`, () => inRepo((root) => {
    const result = runCli(argsFor(root));
    assert.equal(result.status, status);
    check(result.output);
    if (status === 1) assert.deepEqual(readRounds(root), []);
  }));
}

test("CLI record writes the round that readRounds then returns", () => inRepo((root) => {
  runCli(recordArgs(root, { "--routine": "red", "--deep": "green" }));
  appendFileSync(reviewLogFile(root), "not a round\n");
  const rounds = readRounds(root);
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].pr, 7);
  assert.deepEqual([rounds[0].routine, rounds[0].deep], ["red", "green"]);
}));
