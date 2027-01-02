// The engine as a command, for machines with Node and no Python. Same flags,
// output and exit status as bind.py's command (without --batch):
//   node engine/cli.js [--year N] < answers.json     -> {"files": [[dest, text], ...]}
//     (stdin may hold only the choices that differ from the defaults)
//   node engine/cli.js --code bw1-...                -> the answers come from a setup code
//   node engine/cli.js --code bw1-... --write DIR    -> {"written": [...], "staged": [...], "skipped": [...]}
//   ... --write DIR --adopt                          -> the same, with every file outside .bindwright/ staged
//   node engine/cli.js --update DIR                  -> the saved answers rebound and merged (update.js)
//   node engine/cli.js --update-only DIR < {"paths": [...]} -> only those files (update.js)
//   node engine/cli.js --settings DIR                -> the settings layers resolved for that repo (layers.js)
//   node engine/cli.js --audit DIR                   -> how its rules held up in recent sessions (audit.js)
//   node engine/cli.js --export DIR < choices.json   -> the project's setup object written (share.js)
//   node engine/cli.js --remember DIR --layer L < choices.json -> one person's choices written to layer L
//   node engine/cli.js --doctor DIR [--memory-index FILE] -> a health check of that repo and this machine (doctor.js)
//   node engine/cli.js --report DIR < facts.json      -> a bug report drafted without personal data (report.js)
//   node engine/cli.js --remove-plan DIR             -> what setup wrote there, sorted for removal (remove.js)
//   node engine/cli.js --remove-files DIR < {"paths": [...], "state": true} -> those files removed
//   node engine/cli.js --clean-staging DIR [--discard-incoming] -> setup's staging folders removed (staging.js)
//   node engine/cli.js --propose-merge DIR -> the merge each staged file suggests, read only (propose.js)
//   node engine/cli.js --local-exclude DIR < answers.json [--undo] -> the bind's files kept out of git (exclude.js)
//   node engine/cli.js --releases-since DIR -> the plugin's releases since DIR's bound version (releases.js)
//   node engine/cli.js --review-models DIR -> the CI review models and why (review-status.js)
//   node engine/cli.js --keep-base DIR < {"paths": [...]} -> their bases put back to fit the repo's copies (update.js)
// A failure gives {"error": message} and exit status 1.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bind } from "./bind.js";
import { MAX_DEPTH, decodeSetupCode, depthOf } from "./setupcode.js";
import { expandAnswers } from "./model.js";
import { applyFiles } from "./apply.js";
import { decode, forgetLocalRecord, keepBase, runUpdate, runUpdateOnly } from "./update.js";
import { runSettings } from "./layers.js";
import { runAudit } from "./audit.js";
import { exportSetup, rememberChoices } from "./share.js";
import { cliVersionFrom, runDoctor } from "./doctor.js";
import { draftReport } from "./report.js";
import { planRemoval, removeFiles } from "./remove.js";
import { cleanStaging } from "./staging.js";
import { proposeMerges } from "./propose.js";
import { localExclude, undoLocalExclude } from "./exclude.js";
import { releasesForRepo } from "./releases.js";
import { reviewStatus } from "./review-status.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The value after `name`, or undefined when the flag is absent.
function option(argv, name) {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  if (i + 1 === argv.length || argv[i + 1].startsWith("--")) throw new Error(`${name} needs a value`);
  return argv[i + 1];
}

// --remove-plan DIR sorts what setup wrote; --remove-files DIR takes {"paths", "state"} on stdin.
function removal(argv) {
  const plan = option(argv, "--remove-plan");
  if (plan !== undefined) return planRemoval(plan);
  const folder = option(argv, "--remove-files");
  if (folder === undefined) return undefined;
  const { paths, state } = choicesFromStdin();
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string") || typeof state !== "boolean") {
    throw new Error('--remove-files takes {"paths": [file, ...], "state": true or false} on standard input');
  }
  return removeFiles(folder, { paths, state });
}

async function run(argv) {
  const removed = removal(argv);
  if (removed !== undefined) return removed;
  const flags = [
    "--code", "--year", "--write", "--settings",
    "--export", "--remember", "--layer", "--doctor", "--report", "--audit",
  ];
  const [code, year, folder, settings, exported, remember, layer, doctor, report, audit] =
    flags.map((n) => option(argv, n));
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const staging = option(argv, "--clean-staging");
  const discardIncoming = argv.includes("--discard-incoming");
  if (staging !== undefined) return cleanStaging(staging, { discardIncoming });
  const proposal = option(argv, "--propose-merge");
  if (proposal !== undefined) return proposeMerges(proposal);
  const exclude = option(argv, "--local-exclude");
  if (exclude !== undefined) return localExcludeRepo(exclude, argv.includes("--undo"));
  const releases = option(argv, "--releases-since");
  if (releases !== undefined) return releasesForRepo(releases, root);
  const reviewed = option(argv, "--review-models");
  if (reviewed !== undefined) return reviewStatus(reviewed);
  const held = option(argv, "--keep-base");
  if (held !== undefined) return keepBase(held, pathsFromStdin("--keep-base"));
  if (report !== undefined) return reportRepo(report, config);
  if (doctor !== undefined) return doctorRepo(doctor, config, option(argv, "--memory-index"));
  const updated = updateCommand(argv);
  if (updated !== undefined) return updated;
  if (settings !== undefined) return runSettings(settings, config);
  if (audit !== undefined) return runAudit(audit, config);
  if (exported !== undefined) return { setup: exportSetup(exported, choicesFromStdin()) };
  if (remember !== undefined && layer === undefined) throw new Error("--remember needs --layer personal or local");
  if (remember !== undefined) return rememberChoices(remember, config, layer, choicesFromStdin());
  const adopt = argv.includes("--adopt");
  if (adopt && folder === undefined) throw new Error("--adopt needs --write");
  if (year !== undefined && !/^[0-9]+$/.test(year)) throw new Error("--year needs a whole number");
  const answers = expandAnswers(code === undefined
    ? JSON.parse(readFileSync(0, "utf8"))
    : decodeSetupCode(code));
  const bound = await bindAnswers(answers, year === undefined ? undefined : Number(year));
  const files = [...bound.entries()];
  if (folder === undefined) return { files };
  // A new bind's files and record replace what the last update in this clone wrote.
  forgetLocalRecord(folder);
  return applyFiles(files, folder, { adopt });
}

// The plan of a bind: the files as a Map of destination to text, from the answers.
async function bindAnswers(answers, year) {
  const coreFiles = JSON.parse(readFileSync(join(root, "engine", "core-files.json"), "utf8"));
  const readFile = async (p) => readFileSync(join(root, p), "utf8");
  // The template version the pristine render records: VERSION without its "v".
  const version = (await readFile("VERSION")).trim().replace(/^v+/, "");
  return bind(answers, { readFile, coreFiles, year, version });
}

// --local-exclude DIR: the bind's files listed in the clone's exclude file, from the answers on
// standard input. --undo removes that block and reads nothing.
async function localExcludeRepo(folder, undo) {
  if (undo) return undoLocalExclude(folder);
  const answers = expandAnswers(JSON.parse(readFileSync(0, "utf8")));
  const planned = await bindAnswers(answers, undefined);
  return localExclude(folder, [...planned.keys()]);
}

// A scrubbed bug report for the repo at `folder`, from { title, command, error, expected } on stdin.
function reportRepo(folder, config) {
  const what = JSON.parse(readFileSync(0, "utf8"));
  const pluginVersion = readFileSync(join(root, "VERSION"), "utf8").trim().replace(/^v+/, "");
  const cliVersion = cliVersionFrom(process.env.AI_AGENT);
  const facts = { pluginVersion, cliVersion, os: process.platform, engine: "node" };
  const who = { repo: resolve(folder), home: homedir(), user: process.env.USERNAME || process.env.USER || "" };
  return draftReport(folder, config, what, facts, who);
}

// The doctor, for the CLI this session runs (its AI_AGENT) and this plugin's VERSION.
function doctorRepo(folder, config, memoryIndex) {
  const pluginVersion = readFileSync(join(root, "VERSION"), "utf8").trim().replace(/^v+/, "");
  const cliVersion = cliVersionFrom(process.env.AI_AGENT);
  return runDoctor(folder, config, { pluginVersion, cliVersion, memoryIndex });
}

// The {"paths": [file, ...]} a command takes on standard input.
function pathsFromStdin(flag) {
  const { paths } = choicesFromStdin() ?? {};
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) {
    throw new Error(`${flag} takes {"paths": [file, ...]} on standard input`);
  }
  return paths;
}

// The choices /bindwright:export and /bindwright:join pass on standard input.
function choicesFromStdin() {
  const text = decode(readFileSync(0), "the choices on standard input");
  if (depthOf(text) > MAX_DEPTH) throw new Error("the choices on standard input nest too deeply");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("the choices on standard input are not valid JSON");
  }
}

// The bind an update runs: today's templates, with the version they carry.
async function updateBinding() {
  const coreFiles = JSON.parse(readFileSync(join(root, "engine", "core-files.json"), "utf8"));
  const readFile = async (p) => readFileSync(join(root, p), "utf8");
  const version = (await readFile("VERSION")).trim().replace(/^v+/, "");
  const bindWith = (answers, { year }) => bind(answers, { readFile, coreFiles, year, version });
  return { bindWith, version };
}

async function updateRepo(folder) {
  return runUpdate(folder, await updateBinding());
}

async function updateOnlyRepo(folder, paths) {
  return runUpdateOnly(folder, paths, await updateBinding());
}

// --update-only DIR with its paths on standard input, or --update DIR; undefined when neither is given.
function updateCommand(argv) {
  const only = option(argv, "--update-only");
  if (only !== undefined) return updateOnlyRepo(only, pathsFromStdin("--update-only"));
  const folder = option(argv, "--update");
  return folder === undefined ? undefined : updateRepo(folder);
}

let result;
try {
  result = await run(process.argv.slice(2));
} catch (err) {
  result = { error: err.message };
}
// ASCII output, as bind.py writes it, so no console code page can mangle it. Python's ensure_ascii
// also escapes DEL (U+007F), which JSON.stringify leaves raw.
const escape = (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
process.stdout.write(JSON.stringify(result).replace(/[^\x00-\x7e]/g, escape));
process.exitCode = "error" in result ? 1 : 0;
