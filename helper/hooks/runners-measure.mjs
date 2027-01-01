// Measures what this repo's local Linux runners really use while their jobs run, so
// runners-assess.mjs can go by that instead of a guess. `node runners-measure.mjs <owner>/<repo>
// <minutes> [<WSL distro>|sudo]` watches the running services of the repo's runners, on this computer
// (through sudo when asked) or, on Windows, inside the distro, and prints one line of JSON: how many
// runners it watched, how many had a job at once, the most memory one of them and all of them held, and
// the disk of the largest one's folder with the most the disk filled up meanwhile, in GB. A watch that
// saw no job, or found that it could not see all of it, is an error and keeps nothing. Otherwise the result is kept
// for the repo in <Claude config>/mods-data/runners/measured.json. Node 18+, and systemd where the
// runners are. It changes no service and no job.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isEntry } from "./is-entry.mjs";
import { writeFileAtomic } from "./write-file.mjs";

const GIB = 1024 ** 3;
const MAX_MINUTES = 240;
const USAGE = "usage: runners-measure.mjs <owner>/<repo> <minutes> [<WSL distro>|sudo]";
const REPO = /^[\w.-]+\/[\w.-]+$/;

// How the watcher's line starts when it could not see everything.
const FAILED = "error: ";
const WATCHER = fileURLToPath(new URL("./runners-measure.sh", import.meta.url));

/** CLAUDE_CONFIG_DIR when set, otherwise the ~/.claude folder. */
export function configDirOf(env) {
  return env.CLAUDE_CONFIG_DIR || join(os.homedir(), ".claude");
}

/** The file that keeps the last measurement of each repo. */
export function measuredPath(env) {
  return join(configDirOf(env), "mods-data", "runners", "measured.json");
}

/** Every repo's last measurement by lower-case name; null when the file is there and cannot be read. */
export function readMeasured(env) {
  try {
    const kept = JSON.parse(readFileSync(measuredPath(env), "utf8"));
    return kept !== null && typeof kept === "object" && !Array.isArray(kept) ? kept : null;
  } catch (error) {
    return error.code === "ENOENT" ? {} : null;
  }
}

/**
 * The watcher's line as a measurement in GB, or null when it is no such line.
 *
 * ```js
 * parseWatch("2 1 1073741824 2147483648 3221225472"); // { runners: 2, busy: 1, oneGB: 1, allGB: 2, diskGB: 3 }
 * ```
 */
export function parseWatch(line) {
  const figures = line.trim().split(" ").map(Number);
  if (figures.length !== 5 || !figures.every(Number.isSafeInteger)) return null;
  const [runners, busy, ...bytes] = figures;
  const [oneGB, allGB, diskGB] = bytes.map((size) => Math.round((size / GIB) * 100) / 100);
  return { runners, busy, oneGB, allGB, diskGB };
}

// How to reach the watcher. It reads each runner's settings, which only root or the runner's account
// can, so in WSL it runs as root.
function reach(place) {
  if (place === undefined) return [];
  return place === "sudo" ? ["sudo"] : ["wsl.exe", "-d", place, "-u", "root", "--exec"];
}

function watch(repo, minutes, place) {
  const [program, ...args] = [...reach(place), "bash", "-s", "--", repo, String(minutes)];
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (text) => { out += text; });
    child.on("error", reject).on("close", () => resolve(out));
    child.stdin.end(readFileSync(WATCHER, "utf8").replaceAll("\r\n", "\n"));
  });
}

// The kept measurements to add one to. Writing over a file that cannot be read would lose the other repos'.
function keptToAddTo(env) {
  const kept = readMeasured(env);
  if (kept === null) {
    throw new Error(`${measuredPath(env)} cannot be read: repair or delete it, then try again`);
  }
  return kept;
}

function keep(env, repo, measurement) {
  const kept = { ...keptToAddTo(env), [repo.toLowerCase()]: measurement };
  writeFileAtomic(measuredPath(env), `${JSON.stringify(kept, null, 2)}\n`);
}

async function main([repo, minutesText, place]) {
  const minutes = Number(minutesText);
  const minutesFit = Number.isInteger(minutes) && minutes > 0 && minutes <= MAX_MINUTES;
  if (!REPO.test(repo ?? "") || !minutesFit) throw new Error(USAGE);
  keptToAddTo(process.env);
  const output = await watch(repo, minutes, place);
  if (output.startsWith(FAILED)) throw new Error(output.slice(FAILED.length).trim());
  const measurement = parseWatch(output);
  if (measurement === null) throw new Error("the watch gave no figures");
  if (measurement.runners === 0) throw new Error(`no running runner service of ${repo} can be read here`);
  if (measurement.busy === 0) throw new Error("no job ran on these runners while they were watched");
  keep(process.env, repo, { ...measurement, at: new Date().toISOString() });
  process.stdout.write(`${JSON.stringify(measurement)}\n`);
}

if (isEntry(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stdout.write(`${JSON.stringify({ error: error.message })}\n`);
    process.exitCode = 1;
  });
}
