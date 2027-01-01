// Measures what this repo's local Linux runners really use while their jobs run, so
// runners-assess.mjs can go by that instead of a guess. `node runners-measure.mjs <owner>/<repo>
// <minutes> [<WSL distro>]` watches the services of the repo's runners, on this computer or, on
// Windows, inside the distro, and prints one line of JSON: how many runners it watched, how many had
// a job at once, the most memory one of them and all of them held, and the disk of the largest one's
// folder, in GB. A watch that saw no job is an error, since an idle runner says nothing. The result
// is kept for the repo in <Claude config>/mods-data/runners/measured.json. Node 18+, and systemd
// where the runners are. It changes no service and no job.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isEntry } from "./is-entry.mjs";

const GIB = 1024 ** 3;
const MAX_MINUTES = 240;
const USAGE = "usage: runners-measure.mjs <owner>/<repo> <minutes> [<WSL distro>]";
const REPO = /^[\w.-]+\/[\w.-]+$/;

const WATCHER = fileURLToPath(new URL("./runners-measure.sh", import.meta.url));

/** The file that keeps the last measurement of each repo. */
export function measuredPath(env) {
  return join(env.CLAUDE_CONFIG_DIR || join(os.homedir(), ".claude"), "mods-data", "runners", "measured.json");
}

/** Every repo's last measurement by lower-case name; empty when there is none that can be read. */
export function readMeasured(env) {
  try {
    const kept = JSON.parse(readFileSync(measuredPath(env), "utf8"));
    return kept !== null && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
  } catch {
    return {};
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

// The watcher reads each runner's settings, which only root or the runner's account can, so in WSL
// it runs as root.
function watch(repo, minutes, distro) {
  const shell = ["bash", "-s", "--", repo, String(minutes)];
  const [program, ...args] = distro ? ["wsl.exe", "-d", distro, "-u", "root", "--exec", ...shell] : shell;
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (text) => { out += text; });
    child.on("error", reject).on("close", () => resolve(out));
    child.stdin.end(readFileSync(WATCHER, "utf8").replaceAll("\r\n", "\n"));
  });
}

function keep(env, repo, measurement) {
  const path = measuredPath(env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...readMeasured(env), [repo.toLowerCase()]: measurement }, null, 2)}\n`);
}

async function main([repo, minutesText, distro]) {
  const minutes = Number(minutesText);
  const minutesFit = Number.isInteger(minutes) && minutes > 0 && minutes <= MAX_MINUTES;
  if (!REPO.test(repo ?? "") || !minutesFit) throw new Error(USAGE);
  const measurement = parseWatch(await watch(repo, minutes, distro));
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
