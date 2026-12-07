// Installs the helper the installed plugin pins. Only a /bindwright: command the user starts runs
// it, never a hook or session start, as `node follow.mjs install <plugin folder>`, under an install
// lock the Python twin shares, so two
// runs never install at once. It downloads the file the plugin's helper.json names, checks it
// against its SHA-256 and installs it with setup's own npm line, moving to the pin in either
// direction. Every run then brings the hook copies setup installed into ~/.claude/hooks to the
// helper's text, also when the helper was current already, so a refresh cut short finishes at the
// next run; it leaves any copy the user edited and names it. Node 18+.

import { createHash } from "node:crypto";
import { execFileSync, execSync } from "node:child_process";
import {
  closeSync, existsSync, linkSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { swapIn, writeFileAtomic, writeTemp } from "./write-file.mjs";

// Where every release's helper is downloaded from; a pin naming any other place is refused.
const RELEASES = "https://github.com/starfoxcom/bindwright/releases/download/";
// Both together stay under the two minutes a skill's shell call gets by default.
const DOWNLOAD_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 60_000;
// A lock older than this belongs to a session that died mid-install.
const STALE_LOCK_MS = 5 * 60_000;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

const plain = (version) => String(version ?? "").trim().replace(/^v+/, "");

/** The plugin's Node helper pin, or null when it is missing or names anything unexpected. */
export function readPin(pluginFolder) {
  const pin = readJson(join(pluginFolder, "helper.json"));
  const version = plain(pin?.version);
  const node = pin?.node;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !node) return null;
  const isSafe = node.file === `bindwright-${version}.tgz`
    && node.url === `${RELEASES}v${version}/${node.file}`
    && typeof node.sha256 === "string" && /^[0-9a-f]{64}$/.test(node.sha256);
  return isSafe ? { version, file: node.file, url: node.url, sha256: node.sha256 } : null;
}

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`download failed with HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// npm's own script beside this Node, run without a shell so a timeout stops npm itself.
function npmScript() {
  const home = dirname(process.execPath);
  return [join(home, "node_modules", "npm", "bin", "npm-cli.js"),
    join(home, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")].find((path) => existsSync(path));
}

function npmInstall(prefix, file) {
  const args = ["install", "--prefix", prefix, "--no-save", "--ignore-scripts", "--no-audit", "--no-fund", file];
  const options = { stdio: ["ignore", "pipe", "pipe"], timeout: INSTALL_TIMEOUT_MS, windowsHide: true };
  const script = npmScript();
  if (script) execFileSync(process.execPath, [script, ...args], options);
  // npm's .cmd shim on Windows starts only through a shell; the quoted paths are the home
  // folder and a checked file name.
  else if (process.platform === "win32") {
    const quoted = args.map((arg) => (arg === prefix || arg === file ? `"${arg}"` : arg));
    execSync(["npm", ...quoted].join(" "), options);
  } else execFileSync("npm", args, options);
}

const tryCreate = (path) => {
  try {
    closeSync(openSync(path, "wx"));
    return true;
  } catch {
    return false;
  }
};
const ageOf = (path) => Date.now() - statSync(path).mtimeMs;

// Takes the install lock, or returns false while another session holds a live one. A stale
// lock is moved aside before it is judged, so a fresh lock another session took meanwhile
// goes back in place instead of being deleted.
function lock(path) {
  if (tryCreate(path)) return true;
  try {
    if (ageOf(path) < STALE_LOCK_MS) return false;
    const aside = `${path}.${process.pid}`;
    renameSync(path, aside);
    if (ageOf(aside) < STALE_LOCK_MS) {
      try {
        linkSync(aside, path);
      } finally {
        rmSync(aside, { force: true });
      }
      return false;
    }
    rmSync(aside, { force: true });
  } catch {
    return false;
  }
  return tryCreate(path);
}

const helperVersion = (helperHome) =>
  plain(readFileSync(join(helperHome, "node_modules", "bindwright", "VERSION"), "utf8"));

// Present from the moment npm starts until the installed helper reads the pin, so an install that was
// cut short, its process killed included, never reads as current, even once npm wrote VERSION. Setup's manual
// install steps create and delete it the same way, so either path finishes what the other left undone.
const pendingMark = (helperHome) => join(helperHome, "install.pending");

// Whether the helper folder reads `version`; false while it has no VERSION file or an install is unfinished.
function helperReads(helperHome, version) {
  return existsSync(join(helperHome, "node_modules", "bindwright", "VERSION"))
    && !existsSync(pendingMark(helperHome))
    && helperVersion(helperHome) === version;
}

async function install(pin, helperHome, fetchFile, runInstall) {
  const bytes = await fetchFile(pin.url);
  if (createHash("sha256").update(bytes).digest("hex") !== pin.sha256) {
    return { error: "the download does not match the plugin's pin" };
  }
  const file = join(helperHome, pin.file);
  writeFileSync(pendingMark(helperHome), "");
  try {
    writeFileSync(file, bytes);
    runInstall(helperHome, file);
  } finally {
    rmSync(file, { force: true });
  }
  const now = helperVersion(helperHome);
  if (now !== pin.version) return { error: `the helper still reads ${now}` };
  rmSync(pendingMark(helperHome), { force: true });
  return { moved: now };
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
// A hook file, or one module in its package folder; no segment starts with a dot.
const HOOK_PATH = /^[\w-][\w.-]*(\/[\w-][\w.-]*)?\.py$/;
// The folder of modules a hook loads beside it, as home.py names it: `no-ai-attribution.py` → `no_ai_attribution`.
const packageOf = (hook) => hook.slice(0, -3).replace(/-/g, "_");

/** Where the helper keeps the hook copies setup installs, as they ship. */
const hookSources = (helperHome) =>
  join(helperHome, "node_modules", "bindwright", "_core", "global-template", "hooks");

// One hook as the helper ships it, [path, LF text] pairs: the hook, then every module of its
// package folder. Null when the helper does not ship the hook.
function shippedUnit(sources, hook) {
  if (!existsSync(join(sources, hook))) return null;
  const rels = [hook];
  const folder = join(sources, packageOf(hook));
  if (existsSync(folder)) {
    rels.push(...readdirSync(folder).sort().map((name) => `${packageOf(hook)}/${name}`)
      .filter((rel) => HOOK_PATH.test(rel)));
  }
  return rels.map((rel) => [rel, readFileSync(join(sources, ...rel.split("/")), "utf8").replace(/\r\n/g, "\n")]);
}

// Writes a hook's files, [path, text] pairs: every new text goes to a temporary file first, then
// each is swapped in. When a swap fails, every file already swapped is given its old text back (or
// removed, when it is new) before the swap's error is thrown, so the hook is left on its old set; a
// restore that fails too leaves the new text, which the next refresh counts as ours and finishes.
// A session that starts the hook in the moment between two swaps can still load the two versions
// mixed, for that one run. `rename` is the swap itself, replaced only by tests.
function writeUnit(pairs, rename) {
  const old = pairs.map(([path]) => (existsSync(path) ? readFileSync(path) : null));
  const temps = [];
  try {
    for (const [path, text] of pairs) temps.push(writeTemp(path, text));
  } catch (error) {
    for (const temp of temps) rmSync(temp, { force: true });
    throw error;
  }
  let swapped = 0;
  try {
    for (; swapped < pairs.length; swapped++) swapIn(temps[swapped], pairs[swapped][0], rename);
  } catch (error) {
    for (const temp of temps.slice(swapped + 1)) rmSync(temp, { force: true });
    for (let i = 0; i < swapped; i++) {
      try {
        if (old[i] === null) rmSync(pairs[i][0], { force: true });
        else writeFileAtomic(pairs[i][0], old[i]);
      } catch {
        // Kept new: the next refresh finishes this hook.
      }
    }
    throw error;
  }
}

const firstLine = (e) => String(e?.message ?? e).split("\n")[0];
const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

// One recorded hook's refresh. It returns { kept: true } when a file of it is not ours,
// { refreshed: true } after a swap, and `changed` when the record moved; a hook the helper does
// not ship, or one whose file or package folder is a link, is left alone ({}).
function refreshUnit(hook, { files, recorded, copyOf, sources, rename }) {
  const shipped = shippedUnit(sources, hook);
  const pkg = packageOf(hook);
  if (!shipped || [hook, pkg, ...shipped.map(([rel]) => rel)].some((rel) => isLink(copyOf(rel)))) return {};
  const target = Object.fromEntries(shipped.map(([rel, text]) => [rel, sha256(text)]));
  const unit = recorded.filter((rel) => rel === hook || rel.startsWith(`${pkg}/`));
  const onDisk = (rel) => (existsSync(copyOf(rel)) ? sha256(readFileSync(copyOf(rel))) : null);
  // A recorded file is ours while it holds the recorded text or already the helper's; a file the
  // helper ships that the record lacks, only while it is missing or already holds the helper's.
  const isOurs = (rel) => (unit.includes(rel) ? [files[rel], target[rel]] : [null, target[rel]]).includes(onDisk(rel));
  if (![...new Set([...unit, ...Object.keys(target)])].every(isOurs)) return { kept: true };
  const stale = shipped.filter(([rel]) => onDisk(rel) !== target[rel]);
  if (stale.length) writeUnit(stale.map(([rel, text]) => [copyOf(rel), text]), rename);
  let changed = false;
  for (const rel of unit.filter((rel) => !(rel in target))) {
    delete files[rel];
    changed = true;
  }
  for (const [rel, sha] of Object.entries(target).filter(([rel, sha]) => files[rel] !== sha)) {
    files[rel] = sha;
    changed = true;
  }
  return { refreshed: stale.length > 0, changed };
}

/**
 * Brings each hook that home.py's install-hook recorded in ~/.bindwright/hooks.json to the
 * helper's copy, the hook and its package folder together, only when every file of it is ours
 * (refreshUnit): a hook with any file the user edited or added stays whole and is listed in
 * `kept`. A hook that fails is reported in `error` and the others still run; the record keeps
 * every hook that moved. Callers hold the install lock, so npm is never writing the helper's
 * files while they are read.
 */
export function refreshHooks(helperHome, { rename } = {}) {
  const bindwrightHome = dirname(helperHome);
  const hooksDir = join(dirname(bindwrightHome), ".claude", "hooks");
  const recordFile = join(bindwrightHome, "hooks.json");
  const files = readJson(recordFile)?.files;
  const out = { refreshed: [], kept: [] };
  // A hooks folder that is itself a link, such as into a dotfiles repo, is the user's: nothing is written through it.
  if (!files || typeof files !== "object" || isLink(hooksDir)) return out;
  const context = {
    files, recorded: Object.keys(files).filter((rel) => HOOK_PATH.test(rel)),
    copyOf: (rel) => join(hooksDir, ...rel.split("/")), sources: hookSources(helperHome), rename,
  };
  let changed = false;
  for (const hook of context.recorded.filter((rel) => !rel.includes("/") && existsSync(context.copyOf(rel)))) {
    try {
      const outcome = refreshUnit(hook, context);
      if (outcome.kept) out.kept.push(hook);
      if (outcome.refreshed) out.refreshed.push(hook);
      changed ||= Boolean(outcome.changed);
    } catch (e) {
      out.error ??= firstLine(e);
    }
  }
  try {
    if (changed) writeFileAtomic(recordFile, `${JSON.stringify({ schema: 1, files }, null, 2)}\n`);
  } catch (e) {
    out.error ??= firstLine(e);
  }
  return out;
}

// Run as a script, not when a test imports it. The loader names this module
// by its real path, so the command's path is compared after following links.
function isEntry() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

/**
 * The install a user's /bindwright: command runs: the exact pin under the install lock, then the hook copies
 * refreshed. Returns { ready: true, hooks: { refreshed, kept } } once the helper reads the
 * plugin's version, with `hooksError` when a hook could not be refreshed, { busy: true } while
 * another session holds the lock, or { error }. `fetchFile`, `runInstall` and `rename` stand in
 * for the network, npm and the file swap in tests.
 */
export async function installForSetup({
  pluginFolder, helperHome, fetchFile = download, runInstall = npmInstall, rename,
}) {
  const pin = readPin(pluginFolder);
  if (!pin) return { error: "the plugin pins no helper" };
  const lockFile = join(helperHome, "follow.lock");
  if (!lock(lockFile)) return { busy: true };
  try {
    if (!helperReads(helperHome, pin.version)) {
      const outcome = await install(pin, helperHome, fetchFile, runInstall);
      if (outcome.error) return outcome;
    }
    const { error, ...hooks } = refreshHooks(helperHome, { rename });
    return error ? { ready: true, hooks, hooksError: error } : { ready: true, hooks };
  } catch (e) {
    return { error: firstLine(e) };
  } finally {
    rmSync(lockFile, { force: true });
  }
}

if (process.argv[1] && process.argv[2] === "install" && process.argv[3] && isEntry()) {
  // The helper home is three folders above this file: <home>/node_modules/bindwright/hooks.
  const helperHome = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const result = await installForSetup({ pluginFolder: resolve(process.argv[3]), helperHome });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
