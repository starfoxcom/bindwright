// Bindwright's local review rounds, for projects with no CI review. Each round the session
// records (`record <root> --pr <number> --branch <b> --head <sha> --routine <green|red> --deep <green|red>`)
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
const USAGE = [
  "usage: record <root> --pr <number> --branch <branch> --head <sha>",
  "--routine <green|red> --deep <green|red>",
].join(" ");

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
function problemWith({ pr, branch, head, routine, deep }) {
  if (!Number.isSafeInteger(pr) || pr < 1) return "pr must be a positive whole number";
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
 * Appends one round of PR `pr`, the verdicts of the routine and the deep reviewer on `head` of
 * `branch`, and returns the record `{ v, at, pr, branch, head, routine, deep }`. `now` is the
 * round's time. Bad input returns `{ error }` and writes nothing.
 */
export function recordRound(root, { pr, branch, head, routine, deep, now = new Date() }) {
  const problem = problemWith({ pr, branch, head, routine, deep });
  if (problem) return { error: problem };
  const record = { v: FORMAT_VERSION, at: now.toISOString(), pr, branch, head, routine, deep };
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

/**
 * The rounds function countPrs takes: for a PR, its local review rounds in log order, each as
 * `[routine, deep]`. A PR's rounds are the rounds logged under its number, so two PRs merged from
 * one branch at one head commit each keep their own.
 */
export function localRoundsFor(rounds) {
  const byNumber = new Map();
  for (const round of rounds) {
    const group = byNumber.get(round.pr) ?? [];
    group.push([round.routine, round.deep]);
    byNumber.set(round.pr, group);
  }
  return (pr) => byNumber.get(pr.number) ?? [];
}

/** The earliest round's time as an ISO string, or null when there are no rounds. */
export function firstRoundAt(rounds) {
  if (rounds.length === 0) return null;
  const earliest = rounds.reduce((time, round) => Math.min(time, Date.parse(round.at)), Infinity);
  return new Date(earliest).toISOString();
}

const FLAGS = new Set(["--pr", "--branch", "--head", "--routine", "--deep"]);

// The `--name value` pairs after the command, keyed by name without the dashes, or null when an
// argument is not one of FLAGS, a flag comes twice or the last one has no value.
function flagsOf(args) {
  if (args.length % 2 !== 0) return null;
  const flags = Object.create(null);
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index].slice(2);
    if (!FLAGS.has(args[index]) || name in flags) return null;
    flags[name] = args[index + 1];
  }
  return flags;
}

// A `--pr` value of digits only becomes a number; anything else stays text and is refused.
function prNumberOf(text) {
  return /^\d+$/.test(text ?? "") ? Number(text) : text;
}

function main([name, root, ...rest]) {
  const flags = flagsOf(rest);
  if (name !== "record" || !root || !flags) return { error: USAGE };
  const { pr, branch, head, routine, deep } = flags;
  return recordRound(root, { pr: prNumberOf(pr), branch, head, routine, deep });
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
