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
  if (!SHA.test(head)) return "head must be a 40-character lowercase commit id";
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

function groupByBranch(rounds) {
  const byBranch = new Map();
  for (const round of rounds) {
    const group = byBranch.get(round.branch) ?? [];
    group.push(round);
    byBranch.set(round.branch, group);
  }
  return byBranch;
}

// The merge time of the latest PR in `prs` on pr's branch that merged before pr, or -Infinity.
function previousMergeTime(prs, pr, mergedAt) {
  let previous = -Infinity;
  for (const other of prs) {
    if (other.headRefName !== pr.headRefName) continue;
    const time = Date.parse(other.mergedAt);
    if (time < mergedAt && time > previous) previous = time;
  }
  return previous;
}

/**
 * The rounds function countPrs takes: for a merged PR, its local review rounds, oldest first,
 * each as `[routine, deep]`. A round belongs to the PR when its branch is the PR's head branch,
 * it was recorded after the previous merge on that branch and no later than the PR's own merge,
 * so a reused branch name starts fresh. The PR has rounds only when one was on its head commit,
 * since the local review merges on two greens at that commit; otherwise it has none.
 * `earlierPrs` are PRs merged before the ones counted, `{ headRefName, mergedAt }`, so a branch
 * reused across two sends still starts fresh.
 */
export function localRoundsFor(prs, rounds, earlierPrs = []) {
  const byBranch = groupByBranch(rounds);
  const merges = [...earlierPrs, ...prs];
  return (pr) => {
    const mergedAt = Date.parse(pr.mergedAt);
    if (Number.isNaN(mergedAt)) return [];
    const since = previousMergeTime(merges, pr, mergedAt);
    const matching = (byBranch.get(pr.headRefName) ?? [])
      .filter((round) => Date.parse(round.at) > since && Date.parse(round.at) <= mergedAt)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (!matching.some((round) => round.head === pr.headRefOid)) return [];
    return matching.map((round) => [round.routine, round.deep]);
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
