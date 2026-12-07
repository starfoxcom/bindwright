// Bindwright's start-session notice, run from the helper by the repo's
// /start-session skill from the repo root, with `--plugin <plugin folder>`. First
// it brings the helper up to the plugin's pin when the plugin moved ahead (follow.mjs),
// saying so in one line, or once a day per pin why it could not, and names the hook copies
// in ~/.claude/hooks that follow refreshed to the new helper's text or kept. Then, at
// most once a day per repo, it says when the repo's Bindwright files are older
// than the plugin (/bindwright:update brings them up), when the helper is not
// at the plugin's version, or when a newer plugin is out. That check asks the network
// at most once a day, with a short timeout, and prints nothing when offline, when
// nothing is behind, or on any error. Node 18+.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { follow, hookSources } from "./follow.mjs";
import { writeFileAtomic } from "./write-file.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readState, repoKey, stateFileIn } from "./counts.mjs";
import { isDue, savedUsage, scratchLine } from "./scratch-size.mjs";

// The version users can install: the wrights marketplace's pin, which moves only after a release's
// files are built, so a tagged release whose pin has not landed is never announced.
export const LATEST_URL =
  "https://raw.githubusercontent.com/starfoxcom/wrights/main/.claude-plugin/marketplace.json";
const PRISTINE = join(".bindwright", "pristine.json");

// "v1.4.0" or "1.4.0" as [1, 4, 0], or null for anything else.
function parse(version) {
  const m = /^v*(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  return m ? m.slice(1).map(Number) : null;
}

// The version as plain "x.y.z", or null: only this form reaches the text.
const clean = (version) => parse(version)?.join(".") ?? null;

// True when version `a` comes before `b`; false when either is unreadable.
export function older(a, b) {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i] < y[i];
}

// The set-up repo holding `cwd`, or null. The search stops at a git root.
export function findRepo(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, PRISTINE))) return dir;
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return null;
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// Today's entries only, which also clears a damaged cache.
const todays = (shown, today) => Object.entries(shown ?? {}).filter(([, day]) => day === today);

// Writes the cache, keeping today's entries another session saved meanwhile.
function save(cacheFile, cache, today) {
  for (const [key, day] of todays(readJson(cacheFile)?.shown, today)) cache.shown[key] ??= day;
  writeFileAtomic(cacheFile, `${JSON.stringify(cache)}
`);
}

// The line a check gives, or null when the check throws, so it never costs the rest of the notice.
function lineOrNull(check) {
  try {
    return check();
  } catch {
    return null;
  }
}

const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const localToday = () => new Date().toLocaleDateString("en-CA");

// Whether Bindwright `version` was announced today in the update-notice hook's shown record, which
// this notice shares with the hook, so the same news never shows twice and a hook that could not
// speak leaves this notice to say it.
export function hookShownToday(config, version) {
  const shown = readJson(join(config, "bindwright", "update-notice.json"))?.shown;
  return Boolean(version) && isRecord(shown) && shown[`bindwright@${version}`] === localToday();
}

// Marks Bindwright `version` as announced today in that shared record, so the hook does not announce
// it again today. Only when the hook claimed today's check (its marker file for today exists), since
// otherwise it is not running; a write that fails costs a repeated line, never this notice.
export function markHookShown(config, version) {
  const folder = join(config, "bindwright");
  const today = localToday();
  if (!version || !existsSync(join(folder, `update-notice-checked-${today}`))) return;
  const file = join(folder, "update-notice.json");
  const record = readJson(file);
  const cache = isRecord(record) ? record : {};
  const shown = isRecord(cache.shown) ? cache.shown : {};
  try {
    writeFileAtomic(file, JSON.stringify({ ...cache, shown: { ...shown, [`bindwright@${version}`]: today } }));
  } catch {
    // The hook may repeat the line today; this notice already went out.
  }
}

// The line announcing a newer released plugin, or null when the plugin is current.
function releaseLine(pluginVersion, latest) {
  if (!older(pluginVersion, latest)) return null;
  return `Bindwright ${latest} is out; this machine has ${pluginVersion}. Update the plugin with /plugin.`;
}

// The lines about the set-up repo itself: files older than the plugin, extras this machine lacks,
// and a failed review counts send.
async function repoLines(repo, pluginVersion, driftFor, countsFailedAt) {
  const lines = [];
  const repoVersion = clean(readJson(join(repo, PRISTINE))?.version);
  if (older(repoVersion, pluginVersion)) {
    lines.push(`This repo's Bindwright files come from ${repoVersion} and the plugin is ${pluginVersion}: `
      + "/bindwright:update brings them up to date and keeps the repo's own edits.");
  }
  // Only extra names, which come from the engine's fixed list, reach the text.
  const drift = (await driftFor(repo).catch(() => [])).filter((name) => /^[a-z][a-z-]{0,40}$/.test(name));
  if (drift.length) {
    lines.push(`This repo's Bindwright setup expects extras this machine lacks (${drift.join(", ")}): `
      + "/bindwright:join walks through them, and remembers a no.");
  }
  if (Number.isFinite(countsFailedAt)) {
    const day = new Date(countsFailedAt).toLocaleDateString("en-CA");
    lines.push(`This computer shares the review counts, but this repo's last send failed (${day}): `
      + "the next session start or merge tries again. If this keeps showing, check that gh is signed in "
      + "and the network is up.");
  }
  return lines;
}

// The notice text, or null. `fetchLatest()` gives the released version or
// null; `driftFor(repo)` the extras the repo's setup expects that this machine
// lacks; `helperVersion` is the helper's own version; `cacheFile` remembers
// the day of the last check, what it found, and the day each repo last saw a notice.
// `countsFailedAt` is when this repo's last review counts send failed (ms), or null.
// `scratchFor()` gives the line about Claude Code's scratch folders grown huge, or null.
// `hookShown(version)` is true when that version was already announced today in the record shared with
// the update-notice hook, and `markShown(version)` records this notice's announcement there.
export async function notice({
  cwd, today, cacheFile, pluginVersion, helperVersion = null, fetchLatest, driftFor = async () => [],
  countsFailedAt = null, scratchFor = () => null, hookShown = () => false, markShown = () => {},
}) {
  const cache = { checked: null, latest: null, ...readJson(cacheFile) };
  cache.shown = Object.fromEntries(todays(cache.shown, today));
  const repo = findRepo(cwd);
  const key = repo ?? "";
  if (cache.shown[key] === today) return null;
  let dirty = false;
  if (cache.checked !== today) {
    cache.checked = today;
    // Offline keeps what the last check found.
    cache.latest = (await fetchLatest().catch(() => null)) ?? cache.latest;
    dirty = true;
  }
  const helper = clean(helperVersion);
  const latest = clean(cache.latest);
  const release = hookShown(latest) ? null : releaseLine(pluginVersion, latest);
  if (release) markShown(latest);
  const lines = [
    release,
    helper && helper !== clean(pluginVersion)
      ? `Bindwright's helper is ${helper} and the plugin is ${pluginVersion}: `
        + "/bindwright:update brings the helper to the plugin's version."
      : null,
    ...(repo ? await repoLines(repo, pluginVersion, driftFor, countsFailedAt) : []),
    lineOrNull(scratchFor),
  ].filter(Boolean);
  if (lines.length) {
    cache.shown[key] = today;
    dirty = true;
  }
  // A folder the session may not write (a sandboxed shell) costs the once-a-day memory, never the notice.
  if (dirty) {
    try {
      save(cacheFile, cache, today);
    } catch {
      // The notice still goes out; the next run checks again.
    }
  }
  return lines.length ? lines.join("\n") : null;
}

// The Bindwright version the marketplace file at `url` pins, or null; gives up after two seconds.
export async function fetchVersion(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) return null;
  return pinnedVersion(await res.text());
}

/** The version the marketplace text pins for Bindwright, as "x.y.z", or null. */
export function pinnedVersion(text) {
  let plugins;
  try {
    plugins = JSON.parse(text)?.plugins;
  } catch {
    return null;
  }
  const entry = Array.isArray(plugins) ? plugins.find((p) => p?.name === "bindwright") : null;
  return clean(entry?.version);
}

// The engine ships beside this script in the helper.
async function driftOf(root, repo, config) {
  const { runSettings } = await import(pathToFileURL(join(root, "engine", "layers.js")).href);
  return runSettings(repo, config).drift;
}

/** When the repo shares its review counts and its last send failed, the time it failed (ms), else null. */
export function countsFailedAtOf(repo, config) {
  const state = readState(stateFileIn(config));
  const entry = repo && state.share ? state.projects[repoKey(repo)] : null;
  // A repo left out of the counts (no kind) sends nothing, so an old failure no longer matters.
  const failedAt = entry?.kind ? entry.failedAt : null;
  return typeof failedAt === "number" ? failedAt : null;
}

// Starts the opt-in daily counts send for a repo that shares them, in its own
// process, so the session never waits on gh or the network.
function startCountsSend(repo, config) {
  const state = readState(stateFileIn(config));
  if (!repo || !state.share || !state.projects[repoKey(repo)]) return;
  const script = join(dirname(fileURLToPath(import.meta.url)), "counts.mjs");
  const options = { detached: true, stdio: "ignore", windowsHide: true };
  const child = spawn(process.execPath, [script, "send", repo], options);
  child.on("error", () => {});
  child.unref();
}

// Measures the scratch folders again in its own process when the saved measurement is a day old,
// so a slow walk of a huge folder never holds up a session start. The saved file is rewritten
// first, so sessions starting meanwhile see a fresh date and start no second walk.
function startScratchWalk(file) {
  if (!isDue(file)) return;
  writeFileAtomic(file, `${JSON.stringify(savedUsage(file) ?? {})}\n`);
  const script = join(dirname(fileURLToPath(import.meta.url)), "scratch-size.mjs");
  // Started outside the session's folder, which a running process would keep Windows from deleting.
  const options = { detached: true, stdio: "ignore", windowsHide: true, cwd: tmpdir() };
  const child = spawn(process.execPath, [script, "--save", file], options);
  child.on("error", () => {});
  child.unref();
}

// What the follow did to the hook copies: the hooks it refreshed, the edited ones it kept, and an
// error (the next session start tries again). Only a move or a pending refresh carries `hooks`.
function hookLines(followed, helperHome) {
  const hooks = followed.hooks ?? { refreshed: [], kept: [] };
  let text = "";
  if (hooks.refreshed.length) {
    text += `Bindwright's hook copies took the helper's new text: ${hooks.refreshed.join(", ")}.\n`;
  }
  if (followed.hooksError) {
    text += `Bindwright could not refresh all its hook copies in ~/.claude/hooks (${followed.hooksError}): `
      + "the next session start tries again.\n";
  }
  if (hooks.kept.length) {
    text += `Hook copies you edited stay as they are (${hooks.kept.join(", ")}); `
      + `the new text is in ${hookSources(helperHome)}, to compare by hand.\n`;
  }
  return text;
}

async function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  let countsFailedAt = null;
  try {
    // Read before this session's send starts, so a failure it then clears still shows once.
    countsFailedAt = countsFailedAtOf(findRepo(process.cwd()), config);
    startCountsSend(findRepo(process.cwd()), config);
  } catch {
    // The counts never stand in the way of the notice.
  }
  const scratchFile = join(config, "bindwright", "scratch-size.json");
  // The line comes from the last walk, read before this start's walk replaces it.
  const scratch = scratchLine(savedUsage(scratchFile));
  try {
    startScratchWalk(scratchFile);
  } catch {
    // Nor does the scratch walk.
  }
  const readIn = (folder, rel) => {
    const file = join(folder, rel);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  // The plugin names its version in its manifest, or in a VERSION file in a checkout whose
  // manifest has none; the helper names its own in its VERSION file.
  const manifestVersion = (folder) => {
    try {
      const version = JSON.parse(readIn(folder, ".claude-plugin/plugin.json")).version;
      if (version) return version;
    } catch {
      // No manifest, or not JSON: the VERSION file below decides.
    }
    return readIn(folder, "VERSION")?.trim() ?? null;
  };
  const flag = process.argv.indexOf("--plugin");
  // Without --plugin, the helper's version stands in for the plugin's.
  const pluginFolder = flag !== -1 ? process.argv[flag + 1] : undefined;
  // The helper lives at <helper home>/node_modules/bindwright, two folders above root.
  const followed = pluginFolder
    ? await follow({ pluginFolder, helperHome: join(root, "..", "..") })
    : { skipped: "no plugin folder" };
  if (followed.moved) process.stdout.write(`Bindwright's helper moved to ${followed.moved} by itself.\n`);
  if (followed.error) {
    process.stdout.write(`Bindwright's helper could not follow the plugin (${followed.error}): `
      + "/bindwright:update installs it.\n");
  }
  process.stdout.write(hookLines(followed, join(root, "..", "..")));
  const helperVersion = readIn(root, "VERSION")?.trim() ?? null;
  const pluginVersion = pluginFolder ? manifestVersion(pluginFolder) : helperVersion;
  if (!parse(pluginVersion)) return;
  const url = process.env.BINDWRIGHT_LATEST_URL || LATEST_URL;
  const text = await notice({
    cwd: process.cwd(),
    today: new Date().toLocaleDateString("en-CA"),
    cacheFile: join(config, "bindwright", "notice.json"),
    pluginVersion: pluginVersion.replace(/^v+/, ""),
    helperVersion,
    fetchLatest: () => fetchVersion(url),
    driftFor: (repo) => driftOf(root, repo, config),
    countsFailedAt,
    scratchFor: () => scratch,
    hookShown: (version) => hookShownToday(config, version),
    markShown: (version) => markHookShown(config, version),
  });
  if (text) process.stdout.write(`${text}\n`);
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

if (process.argv[1] && isEntry()) {
  main().catch(() => {});
}
