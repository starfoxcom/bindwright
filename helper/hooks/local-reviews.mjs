// Bindwright's local review rounds, for projects with no CI review. Each round the session
// records (`record <root> --branch <b> --head <sha> --routine <green|red> --deep <green|red>`)
// is one JSON line in `<git common dir>/bindwright/local-reviews.jsonl`, inside .git, so no
// push carries it. counts.mjs reads the log when the project turns local review counts on.
// Node 18+, no dependencies; a bad round writes nothing.

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FORMAT_VERSION = 1;
const SHA = /^[0-9a-f]{40}$/;
const VERDICTS = new Set(["green", "red"]);
const MAX_BRANCH_LENGTH = 255;
const BRANCH_FORBIDDEN = /[\s\p{Cc}]/u;
const USAGE = "usage: record <root> --branch <branch> --head <sha> --routine <green|red> --deep <green|red>";

/** The log file: `bindwright/local-reviews.jsonl` under the repo's git common directory. */
export function reviewLogFile(root) {
  const commonDir = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: resolve(root),
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  return join(resolve(root, commonDir), "bindwright", "local-reviews.jsonl");
}

// The first problem with a round's fields, or null when they are all valid.
function problemWith({ branch, head, routine, deep }) {
  if (typeof branch !== "string" || branch === "") return "branch must not be empty";
  if (branch.length > MAX_BRANCH_LENGTH) return `branch is longer than ${MAX_BRANCH_LENGTH} characters`;
  if (BRANCH_FORBIDDEN.test(branch)) return "branch has a space or a control character";
  if (branch.startsWith("-")) return "branch starts with a dash";
  if (typeof head !== "string" || !SHA.test(head)) {
    return "head must be a 40-character lowercase commit id";
  }
  if (!VERDICTS.has(routine) || !VERDICTS.has(deep)) return "routine and deep must each be green or red";
  return null;
}

/**
 * Appends one round, the verdicts of the routine and the deep reviewer on `head` of `branch`,
 * and returns the record `{ v, at, branch, head, routine, deep }`. `now` is the round's time.
 * Bad input returns `{ error }` and writes nothing.
 */
export function recordRound(root, { branch, head, routine, deep, now = new Date() }) {
  const problem = problemWith({ branch, head, routine, deep });
  if (problem) return { error: problem };
  const record = { v: FORMAT_VERSION, at: now.toISOString(), branch, head, routine, deep };
  try {
    const file = reviewLogFile(root);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(record)}\n`);
  } catch (error) {
    return { error: error.message };
  }
  return record;
}

// The record a log line holds, or null when the line is not a valid round.
function parseRound(line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  const valid = record?.v === FORMAT_VERSION
    && typeof record.at === "string"
    && !Number.isNaN(Date.parse(record.at))
    && problemWith(record) === null;
  return valid ? record : null;
}

/** Every valid round in the log, in file order. Malformed lines are skipped; no log is []. */
export function readRounds(root) {
  let text;
  try {
    text = readFileSync(reviewLogFile(root), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").map(parseRound).filter(Boolean);
}

// Each branch's rounds, oldest first by this computer's clock.
function groupByBranch(rounds) {
  const byBranch = new Map();
  for (const round of rounds) {
    const group = byBranch.get(round.branch) ?? [];
    group.push(round);
    byBranch.set(round.branch, group);
  }
  for (const group of byBranch.values()) group.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return byBranch;
}

// The PRs in `merges` on pr's branch that GitHub merged before pr.
function earlierOnBranch(merges, pr, mergedAt) {
  return merges.filter((other) => other.headRefName === pr.headRefName
    && Date.parse(other.mergedAt) < mergedAt);
}

// The index of the first of `branchRounds` before `end` that belongs to pr: after the last round on
// an earlier PR's head commit, and after the merge of any earlier PR that has no round on its head,
// the one bound left that compares GitHub's clock with this computer's.
function firstRoundIndex(branchRounds, end, earlier) {
  const earlierHeads = new Set(earlier.map((other) => other.headRefOid));
  const roundHeads = new Set(branchRounds.map((round) => round.head));
  const floor = earlier.filter((other) => !roundHeads.has(other.headRefOid))
    .reduce((time, other) => Math.max(time, Date.parse(other.mergedAt)), -Infinity);
  let start = 0;
  for (let index = 0; index < end; index += 1) {
    const round = branchRounds[index];
    if (earlierHeads.has(round.head) || Date.parse(round.at) <= floor) start = index + 1;
  }
  return start;
}

/**
 * The rounds function countPrs takes: for a merged PR, its local review rounds, oldest first,
 * each as `[routine, deep]`. The PR's rounds end at the last round on its head commit, since the
 * local review merges on two greens at that commit, so a PR with no round there has none. They
 * start after the previous PR on the same branch name: after its own head commit's rounds, so a
 * reused branch name starts fresh. The head commit, not the merge time, marks the end, since
 * GitHub's clock and this computer's need not agree. `earlierPrs` are PRs merged before the ones
 * counted, `{ headRefName, headRefOid, mergedAt }`, so a branch reused across two sends still
 * starts fresh.
 */
export function localRoundsFor(prs, rounds, earlierPrs = []) {
  const byBranch = groupByBranch(rounds);
  const merges = [...earlierPrs, ...prs];
  return (pr) => {
    const mergedAt = Date.parse(pr.mergedAt);
    if (Number.isNaN(mergedAt)) return [];
    const branchRounds = byBranch.get(pr.headRefName) ?? [];
    const end = branchRounds.findLastIndex((round) => round.head === pr.headRefOid);
    if (end < 0) return [];
    const start = firstRoundIndex(branchRounds, end, earlierOnBranch(merges, pr, mergedAt));
    return branchRounds.slice(start, end + 1).map((round) => [round.routine, round.deep]);
  };
}

/** The earliest round's time as an ISO string, or null when there are no rounds. */
export function firstRoundAt(rounds) {
  if (rounds.length === 0) return null;
  const earliest = rounds.reduce((time, round) => Math.min(time, Date.parse(round.at)), Infinity);
  return new Date(earliest).toISOString();
}

// The `--name value` pairs after the command, keyed by name without the dashes.
function flagsOf(args) {
  const flags = Object.create(null);
  for (let index = 0; index < args.length; index += 2) {
    flags[args[index].replace(/^--/, "")] = args[index + 1];
  }
  return flags;
}

function main([name, root, ...rest]) {
  if (name !== "record" || !root) return { error: USAGE };
  const { branch, head, routine, deep } = flagsOf(rest);
  return recordRound(root, { branch, head, routine, deep });
}

// Run as a script or the CLI, not when a test imports it. The path is compared after following links.
function isEntry() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (process.argv[1] && isEntry()) {
  const result = main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = "error" in result ? 1 : 0;
}
