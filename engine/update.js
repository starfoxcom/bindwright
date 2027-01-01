// /bindwright:update's engine step: a three-way merge of each repo file. The
// base is the file as the last bind rendered it (.bindwright/pristine.json, or
// for a git-ignored file this clone's own record: see withLocalBases),
// ours is the repo's copy, theirs is the same answers rendered from today's
// templates. update.py is the Python twin; a test runs both on the same cases.

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { STAGING, ANSWERS, PRISTINE, stateJson } from "./bind.js";
import { OWNED, isOwned, keptSections, ownedPatterns, settleKeptClashes } from "./keep.js";
import { settleMovedClashes } from "./moved.js";
import { safe, refuseLinks } from "./apply.js";
import { expandAnswers } from "./model.js";
import { parsePlainObject } from "./propose.js";
import { missingReport, staleReport, unlinkedReport } from "./missing.js";
import { recordAt, shippedBases, textAt } from "./shipped.js";

// The file in git's folder that holds the bases the last update decided against: the record it
// replaced, with this clone's own base for a git-ignored file it took one for, develop's for a file
// its branch got ahead of its record, and the base of a file already moved under its new name. Every
// text under `held` stays in it, landed or not, since a hold judges each anew.
const BEFORE = "bindwright-pristine-before.json";
// The one holding the record the last update wrote, which the live-check hook reads on any branch.
const AFTER = "bindwright-pristine-after.json";
// The git-ignored paths whose text in AFTER the repo's copy holds, as a JSON list: as kubectl keeps
// each object's last-applied configuration, an update lists only the files it settled, and only
// once its last write is done. An update removes it before its first write, setup removes it, and
// a base held back takes its path off. A record without it is never read as a base.
const DONE = "bindwright-pristine-after.done";
// The outcomes that write the text the new record holds, or a merge of it, to the repo's copy.
const SETTLED = ["added", "updated", "merged"];

// The rendered repo files under the paths they belong at, as the pristine
// render records them: staged ones without the staging prefix, and none of
// setup's own files.
export function repoFiles(rendered) {
  const out = new Map();
  for (const [dest, text] of rendered) {
    if (dest.startsWith(STAGING)) out.set(dest.slice(STAGING.length), text);
    else if (!dest.startsWith(".bindwright/")) out.set(dest, text);
  }
  return out;
}

// True when every kept section of `ours` survives in `merged` word for word.
function keepsSections(ours, merged, path) {
  const lines = ours.split("\n");
  return keptSections(ours, path).every(([first, last]) => merged.includes(lines.slice(first - 1, last).join("\n")));
}

// What can happen to a file. "deleted": the repo removed a file the bind
// wrote, which stays removed; "removed": the templates dropped a file the repo
// never changed, which the skill offers to delete; "removed_edited": the same
// for a file the repo changed, which stays.
export const OUTCOMES = [
  "updated", "merged", "added", "staged", "unchanged", "conflict", "owned", "deleted", "removed", "removed_edited",
];

// Files the templates moved, old path to new. An update merges the repo's copy
// at the old path, edits included, into the new path and deletes the old file.
export const RENAMES = {
  ".claude/skills/session-close/SKILL.md": ".claude/skills/close-session/SKILL.md",
  ".claude/skills/session-start/SKILL.md": ".claude/skills/start-session/SKILL.md",
};

// The renames this update carries out, new path to old: the bind last wrote
// the old path, today's templates have only the new one, and the repo holds
// nothing at the new path and owns neither.
function movesFor(theirsAll, pristine, { readRepo, owned }) {
  const moves = new Map();
  for (const [from, to] of Object.entries(RENAMES)) {
    const due = theirsAll.has(to) && !theirsAll.has(from) && from in pristine.files && !(to in pristine.files);
    if (due && !isOwned(from, owned) && !isOwned(to, owned) && readRepo(to) === null) moves.set(to, from);
  }
  return moves;
}

// The record with the base of each file that already sits at its new path while the record still
// names the old one, as after runUpdateOnly, which moves a file and writes no record.
function withMovedBases(pristine, theirsAll, { readRepo, owned }) {
  const files = { ...pristine.files };
  for (const [from, to] of Object.entries(RENAMES)) {
    const recorded = theirsAll.has(to) && !theirsAll.has(from) && from in files && !(to in files);
    if (!recorded || isOwned(from, owned) || isOwned(to, owned)) continue;
    if (readRepo(from) !== null || readRepo(to) === null) continue;
    files[to] = files[from];
    delete files[from];
  }
  return { ...pristine, files };
}

// The old path a renamed file is owned through: the project owns that path and
// still has it (a file there, or the base the bind last wrote), and the repo has
// nothing at the new one. The template then adds no second copy, and the new path
// is not recorded as written, so the file arrives once the claim is dropped: moved
// when the old path's base is kept, added when it is not.
function ownedOldPath(path, { pristine, owned, readRepo }) {
  return Object.keys(RENAMES).find((old) => RENAMES[old] === path && isOwned(old, owned)
    && (old in pristine.files || readRepo(old) !== null) && readRepo(path) === null);
}

// Prose only: in settings or code, the templates' lines may set again what a kept section sets.
const settleProse = (lineMerge, texts) =>
  settleMovedClashes(settleKeptClashes(lineMerge, MERGE_LABELS, texts), MERGE_LABELS, texts);

function decide(path, { ours, base, theirs }, merge) {
  if (theirs === undefined) {
    if (ours === null) return ["deleted"];
    return ours === base ? ["removed"] : ["removed_edited"];
  }
  if (base === undefined) {
    if (ours === null) return ["added", theirs];
    return ours === theirs ? ["unchanged"] : ["staged", theirs];
  }
  if (ours === null) return ["deleted"];
  if (ours === theirs || base === theirs) return ["unchanged"];
  if (ours === base) return ["updated", theirs];
  const lineMerge = merge(ours, base, theirs);
  const { text, conflicts } = path.endsWith(".md") ? settleProse(lineMerge, [ours, base, theirs]) : lineMerge;
  // Git's line merge cannot place a key the repo moved; a key-by-key merge can.
  if (conflicts && path.endsWith(".json")) {
    const merged = mergeJson(ours, base, theirs);
    if (merged !== null && keepsSections(ours, merged, path)) return ["merged", merged];
  }
  if (conflicts || !keepsSections(ours, text, path)) return ["conflict", text];
  return ["merged", text];
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Whether the repo's copy holds every change from the base to the held text: merging them in leaves
// it as it was. Without a base, or where the project's own lines touch the changed ones, only an
// equal copy shows it.
function hasLanded(ours, { base, held }, merge) {
  if (ours === held) return true;
  if (ours === null || typeof base !== "string") return false;
  const { text, conflicts } = merge(ours, base, held);
  return !conflicts && text === ours;
}

// The record with the text keepBase held back as the base of each file where that text has landed.
// Every other held file keeps its older base, so what has not landed is offered again.
function withLandedBases({ held, ...pristine }, { readRepo, owned, merge }) {
  const landed = [];
  for (const [path, text] of Object.entries(isObject(held) ? held : {})) {
    if (typeof text !== "string" || isOwned(path, owned)) continue;
    const base = Object.hasOwn(pristine.files, path) ? pristine.files[path] : undefined;
    if (hasLanded(readRepo(path), { base, held: text }, merge)) landed.push([path, text]);
  }
  return { ...pristine, files: { ...pristine.files, ...Object.fromEntries(landed) } };
}

// Decides every file. `rendered` is the new bind's Map, `pristine` the parsed
// pristine.json, `readRepo(path)` the repo's text or null, `owned` the
// patterns from .bindwright/owned, `merge(ours, base, theirs)` gives
// { text, conflicts }. Returns the lists by outcome, the files to write and
// stage, and the new pristine render. A conflicted file is staged as the
// merge left it, markers and all, and its base still moves on, so once the
// user settles it the next update does not raise the same clash again.
export function planUpdate(rendered, pristine, { readRepo, owned, merge, version }) {
  const theirsAll = repoFiles(rendered);
  const paths = [...new Set([...Object.keys(pristine.files), ...theirsAll.keys()])].sort();
  const result = {
    write: [], stage: [], pristine: {}, renamed: [], remove: [], owned_changed: [], priors: new Map(),
  };
  for (const outcome of OUTCOMES) result[outcome] = [];
  const moves = movesFor(theirsAll, pristine, { readRepo, owned });
  const movedFrom = new Set(moves.values());
  for (const path of paths) {
    if (movedFrom.has(path)) continue;
    const from = moves.get(path);
    const theirs = theirsAll.get(path);
    const ownedOld = ownedOldPath(path, { pristine, owned, readRepo });
    if (ownedOld !== undefined || isOwned(path, owned)) {
      result.owned.push(path);
      if (ownedOld !== undefined) {
        if (ownedOld in pristine.files) result.pristine[ownedOld] = pristine.files[ownedOld];
      } else if (theirs !== undefined) {
        result.pristine[path] = theirs;
        // The templates changed a file the project owns: the project's copy never gets it by itself,
        // so the new text waits in the staging folder until someone settles it.
        if (pristine.files[path] !== theirs) {
          result.owned_changed.push(path);
          result.stage.push([STAGING + path, theirs]);
        }
      }
      continue;
    }
    const ours = readRepo(from ?? path);
    const base = pristine.files[from ?? path];
    const [outcome, text] = decide(path, { ours, base, theirs }, merge);
    result[outcome].push(path);
    if (outcome === "updated" || outcome === "merged" || outcome === "added") {
      result.write.push([path, text]);
      result.priors.set(path, [base, ours].filter((t) => typeof t === "string"));
    }
    if (outcome === "staged" || outcome === "conflict") result.stage.push([STAGING + path, text]);
    // A moved file the merge leaves as it was, or stages, still lands at its new path.
    if (from && (outcome === "unchanged" || outcome === "conflict")) result.write.push([path, ours]);
    if (from && ours !== null) {
      result.renamed.push([from, path]);
      result.remove.push(from);
    }
    if (theirs !== undefined) result.pristine[path] = theirs;
  }
  result.pristine = { version, year: pristine.year, files: result.pristine };
  return result;
}

// A three-way merge by git, which every set-up repo has: its exit status is
// the number of conflicts. Each clash shows all three versions, labelled.
export const MERGE_LABELS = ["this repo", "last setup or update", "today's templates"];

// The text with a final newline, which git's line merge needs to read its last
// line as the same line on every side; an empty text stays empty.
const ended = (text) => (text === "" || text.endsWith("\n") ? text : `${text}\n`);

// The result ends as the repo's copy does, with or without a final newline,
// conflicts included.
export function gitMerge(ours, base, theirs) {
  const dir = mkdtempSync(join(tmpdir(), "bindwright-merge-"));
  const endedAsOurs = (text) => (ended(ours) !== ours && text.endsWith("\n") ? text.slice(0, -1) : text);
  try {
    const at = (name, text) => {
      writeFileSync(join(dir, name), ended(text));
      return join(dir, name);
    };
    const labels = MERGE_LABELS.flatMap((l) => ["-L", l]);
    const args = ["merge-file", "-p", "--diff3", ...labels, at("ours", ours), at("base", base), at("theirs", theirs)];
    try {
      return { text: endedAsOurs(decode(execFileSync("git", args), "git merge-file's output")), conflicts: 0 };
    } catch (err) {
      const clashes = typeof err.status === "number" && err.status > 0 && err.status < 128;
      if (clashes) return { text: endedAsOurs(decode(err.stdout, "git merge-file's output")), conflicts: err.status };
      throw err;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BOM = "\uFEFF";
const ABSENT = Symbol("absent");
const CLASH = Symbol("clash");
const MAX_INDENT = 10; // JSON.stringify uses at most 10 characters of an indent string

// A key-by-key three-way merge of three JSON objects, for the clashes git's line
// merge reports when the repo moved keys. Null when a value clashes or a text is
// not a JSON object both twins reprint alike.
function mergeJson(ours, base, theirs) {
  const parsed = [ours, base, theirs].map(parseObject);
  if (parsed.includes(null)) return null;
  const merged = mergeValue(...parsed);
  if (merged === CLASH) return null;
  const indent = indentOf(ours);
  if (indent.length > MAX_INDENT) return null;
  const body = JSON.stringify(merged, null, indent);
  return (ours.startsWith(BOM) ? BOM : "") + body + (ours.endsWith("\n") ? "\n" : "");
}

// The object of a text the twins both read and reprint alike (propose.js holds those rules),
// with no key repeated.
function parseObject(text) {
  const plain = text.startsWith(BOM) ? text.slice(1) : text;
  const value = parsePlainObject(plain);
  return value !== null && !repeatsAKey(plain) ? value : null;
}

// Whether an object in the text, already read as plain JSON, holds a key twice: JSON.parse
// keeps only the last copy, so the reprint would drop the others.
function repeatsAKey(text) {
  const objects = [];
  let previous = null;
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:]/g)) {
    if (token === "{") objects.push(new Set());
    else if (token === "[") objects.push(null);
    else if (token === "}" || token === "]") objects.pop();
    else if (token === ":") {
      const keys = objects.at(-1);
      const key = JSON.parse(previous);
      if (keys.has(key)) return true;
      keys.add(key);
    }
    previous = token;
  }
  return false;
}

// The indent the repo's copy uses: the leading whitespace of its first indented line, found
// after a \n only, as the Python twin finds it.
function indentOf(text) {
  const match = /\n([ \t]+)\S/.exec(text);
  return match ? match[1] : "  ";
}

// ABSENT stands for a key a version does not have. A value that every version
// changed differently is CLASH. Objects merge key by key first, so the repo's
// key order holds even where it changed nothing else.
function mergeValue(o, b, t) {
  if (isObject(o) && isObject(b) && isObject(t)) return mergeObject(o, b, t);
  if (same(o, t)) return o;
  if (same(o, b)) return t;
  if (same(t, b)) return o;
  return CLASH;
}

// The repo's keys in its order, then the keys only the templates have.
function mergeObject(o, b, t) {
  const keys = [...Object.keys(o), ...Object.keys(t).filter((key) => !Object.hasOwn(o, key))];
  const entries = [];
  for (const key of keys) {
    const value = mergeValue(member(o, key), member(b, key), member(t, key));
    if (value === CLASH) return CLASH;
    if (value !== ABSENT) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

const member = (object, key) => (isObject(object) && Object.hasOwn(object, key) ? object[key] : ABSENT);

// Objects compare without regard to key order, arrays in order.
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => same(item, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

// Strict UTF-8 that keeps a byte order mark, as Python's decoder does: a file
// that is not UTF-8 stops the update instead of being written back damaged.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decode(bytes, what) {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new Error(`${what} is not UTF-8 text`);
  }
}

// Why a file cannot be read, in the words update.py and layers.py share.
const UNREADABLE = {
  EISDIR: "it is a folder",
  ENOTDIR: "a folder above it is a file",
  EACCES: "permission denied",
  EPERM: "permission denied",
};

// True when a folder above `path` is a file.
function fileAbove(path) {
  for (let above = dirname(path); above !== dirname(above); above = dirname(above)) {
    if (statSync(above, { throwIfNoEntry: false })?.isFile()) return true;
  }
  return false;
}

// The bytes of a file, or null when it is missing. Any other failure to read
// it is refused with the file's name and the reason.
export function readState(path, file) {
  try {
    return readFileSync(path);
  } catch (err) {
    if (err.code === "ENOENT" && !fileAbove(path)) return null;
    // Windows reports a path under a file as ENOENT, which means ENOTDIR here.
    const code = err.code === "ENOENT" ? "ENOTDIR" : err.code;
    throw new Error(`${file} cannot be read (${UNREADABLE[code] ?? code ?? "unknown error"})`);
  }
}

// The repo's text at a path with \r\n turned into \n, or null when it has none.
export function reader(root) {
  return (path) => {
    const bytes = readState(join(root, ...path.split("/")), path);
    return bytes === null ? null : decode(bytes, path).replace(/\r\n/g, "\n");
  };
}

function put(root, path, text, flag = "w") {
  const target = join(root, ...path.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, { encoding: "utf8", flag });
}

// Saves the bind record, leaving a file that differs from it in line endings alone as it is: git
// checks it out with CRLF on Windows, and a rewrite would show as a change with an empty diff.
function putRecord(root, text) {
  if (reader(root)(PRISTINE) !== text) put(root, PRISTINE, text);
}

// Deletes a moved file's old copy, then its folder once nothing else is in it.
function removeMoved(root, path) {
  const target = join(root, ...path.split("/"));
  rmSync(target, { force: true });
  try {
    if (readdirSync(dirname(target)).length === 0) rmdirSync(dirname(target));
  } catch {
    // The folder is gone or still holds the project's own files.
  }
}

// What sits at a path without following a link: "link", "other" or null.
function entry(root, path) {
  const stat = lstatSync(join(root, ...path.split("/")), { throwIfNoEntry: false });
  if (!stat) return null;
  return stat.isSymbolicLink() ? "link" : "other";
}

// Binds the saved answers with today's templates and the saved year, writes
// what merged cleanly, stages new files the repo already has and conflicts,
// and records the new pristine render. `bindWith(answers, { year, version })`
// returns a bind. Returns every outcome list plus `skipped`: staged copies
// left from before, which stay as they were; and `missing`, `unlinked` and `stale`: the broken
// pointers the update leaves behind (missing.js).
export async function runUpdate(root, { bindWith, version }) {
  const { read, rendered, pristine, before, plan, taken } = await planRepo(root, { bindWith, version });
  // Every check before the first write, so a refusal leaves the repo as it was.
  // A staged copy that already exists is skipped, not written, so it is not checked.
  const { fresh, skipped } = stagedCopies(root, plan.stage);
  refuseLinks(root, [...plan.write.map(([path]) => path), PRISTINE, ...fresh, ...plan.remove]);
  const renamedFrom = Object.fromEntries(Object.entries(RENAMES).map(([from, to]) => [to, from]));
  for (const path of skipped) {
    // The old staged copy is unsettled, so its file keeps the old base and the next update stages it again.
    // A renamed file's base is still under its old name.
    const base = path in pristine.files ? path : renamedFrom[path];
    if (base in pristine.files) plan.pristine.files[path] = pristine.files[base];
    else delete plan.pristine.files[path];
  }
  // Both records are saved first, so a failure to save one stops the update before any repo write,
  // and the done mark goes before them, so AFTER is never read as the files' base before they hold it.
  const record = stateJson(plan.pristine);
  const settled = settledFiles(root, plan, taken, read);
  forgetLocalRecord(root);
  for (const [name, text] of [[BEFORE, stateJson(before)], [AFTER, record]]) {
    const path = gitFile(root, name);
    if (path !== null) writeFileSync(path, text);
  }
  carryOut(root, plan, skipped);
  putRecord(root, record);
  markLocalRecordDone(root, settled);
  return {
    ...Object.fromEntries(OUTCOMES.map((o) => [o, plan[o]])),
    renamed: plan.renamed,
    owned_changed: plan.owned_changed,
    skipped,
    missing: missingReport(root, writtenFiles(plan), repoFiles(rendered)),
    unlinked: unlinkedReport(root, plan.added, repoFiles(rendered), pristine.files),
    stale: staleReport(root, plan, repoFiles(rendered), pristine.files),
  };
}

// The plan of the next update, read without writing anything: the saved answers bound with today's
// templates, each file decided against its base.
async function planRepo(root, { bindWith, version }) {
  const read = reader(root);
  const [answers, saved] = [ANSWERS, PRISTINE].map(read);
  if (answers === null || saved === null) {
    throw new Error(`${ANSWERS} or ${PRISTINE} is missing: this repo was not set up with /bindwright:setup`);
  }
  const recorded = JSON.parse(saved);
  const held = isObject(recorded.held) ? Object.keys(recorded.held) : [];
  const bad = [...new Set([...Object.keys(recorded.files), ...held])].filter((p) => !safe(p));
  if (bad.length) throw new Error(`Refusing paths outside the repo in ${PRISTINE}: ${bad.join(", ")}`);
  const rendered = await bindWith(expandAnswers(JSON.parse(answers)), { year: recorded.year, version });
  const owned = ownedPatterns(read(OWNED) ?? "");
  const { bases, taken } = withLocalBases(root, recorded, repoFiles(rendered));
  const moved = withMovedBases(bases, repoFiles(rendered), { readRepo: read, owned });
  const before = withShippedBases(root, moved, repoFiles(rendered), { read, owned, version });
  const pristine = withLandedBases(before, { readRepo: read, owned, merge: gitMerge });
  const plan = planUpdate(rendered, pristine, { readRepo: read, owned, merge: gitMerge, version });
  return { read, rendered, pristine, before, plan, taken };
}

// A plan's writes, staged copies and removals; a staged copy already there, in `skipped`, stays.
function carryOut(root, plan, skipped) {
  for (const [path, text] of plan.write) put(root, path, text);
  for (const [path, text] of plan.stage) {
    if (!skipped.includes(path.slice(STAGING.length))) put(root, path, text, "wx");
  }
  for (const path of plan.remove) removeMoved(root, path);
}

/**
 * Updates only the files `paths` names, each decided as runUpdate decides it. A name is a file's
 * path or the old path of a file the templates moved. Writes no record and no done mark, so the
 * next runUpdate and keepBase read the bases of the last runUpdate.
 */
export async function runUpdateOnly(root, paths, { bindWith, version }) {
  if (!paths.length) throw new Error("No paths given: name the files to update");
  const { plan } = await planRepo(root, { bindWith, version });
  const chosen = namedPlan(plan, namedFiles(plan, paths));
  const { fresh, skipped } = stagedCopies(root, chosen.stage);
  refuseLinks(root, [...chosen.write.map(([path]) => path), ...fresh, ...chosen.remove]);
  carryOut(root, chosen, skipped);
  return {
    ...Object.fromEntries(OUTCOMES.map((o) => [o, chosen[o]])),
    renamed: chosen.renamed,
    owned_changed: chosen.owned_changed,
    skipped,
  };
}

// The paths the names stand for: a file's own path, or the old path of a file the templates moved.
// Any other name is refused, and every such name is listed in the error.
function namedFiles(plan, paths) {
  const known = new Map(OUTCOMES.flatMap((outcome) => plan[outcome]).map((path) => [path, path]));
  for (const [from, to] of Object.entries(RENAMES)) {
    if (known.has(to) && !known.has(from)) known.set(from, to);
  }
  const unknown = paths.filter((name) => !known.has(name));
  if (unknown.length) throw new Error(`Not a file this update decides: ${unknown.join(", ")}`);
  return new Set(paths.map((name) => known.get(name)));
}

// The plan's entries for the named files only: in each outcome list, and in the writes, stages,
// renames, removals and owned changes.
function namedPlan(plan, named) {
  const renamed = plan.renamed.filter(([, to]) => named.has(to));
  const chosen = {
    write: plan.write.filter(([path]) => named.has(path)),
    stage: plan.stage.filter(([path]) => named.has(path.slice(STAGING.length))),
    renamed,
    remove: renamed.map(([from]) => from),
    owned_changed: plan.owned_changed.filter((path) => named.has(path)),
  };
  for (const outcome of OUTCOMES) chosen[outcome] = plan[outcome].filter((path) => named.has(path));
  return chosen;
}

// The staged copies to write, and those the staging folder already holds: those stay as they are,
// reported by their paths without the staging prefix.
function stagedCopies(root, stage) {
  const paths = stage.map(([path]) => path);
  const held = paths.filter((path) => entry(root, path) !== null);
  return {
    fresh: paths.filter((path) => !held.includes(path)),
    skipped: held.map((path) => path.slice(STAGING.length)),
  };
}

// The git-ignored files this update settled, for the done mark. An unchanged file counts only when
// its copy is today's text or its base was this clone's own (`taken`), since the branch's record
// may not describe an ignored copy.
function settledFiles(root, plan, taken, read) {
  const vouched = (path) => taken.includes(path) || read(path) === plan.pristine.files[path];
  return gitIgnored(root, [...SETTLED.flatMap((outcome) => plan[outcome]), ...plan.unchanged.filter(vouched)]);
}

// The files this update wrote with a new text (added, merged or updated), each with that text
// and its priors: the base the update decided it against and the repo's copy before it.
function writtenFiles(plan) {
  const written = new Map(plan.write);
  return [...plan.added, ...plan.merged, ...plan.updated].map((path) => ({
    path, text: written.get(path), priors: plan.priors.get(path),
  }));
}

// A pristine record parsed from its JSON text, with a files object; anything else is refused,
// naming `what`.
function recordOf(text, what) {
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    record = null;
  }
  if (!isObject(record) || !isObject(record.files)) throw new Error(`${what} holds no record of the files setup wrote`);
  return record;
}

// Where an update keeps a record (BEFORE or AFTER), as dpkg and ucf keep a config file's previous
// copy: inside git's own folder, so it is never committed, also where .bindwright/ stays out of git,
// and every branch of the clone reads the same file. Null outside a git repo.
function gitFile(root, name) {
  try {
    const args = ["-C", root, "rev-parse", "--git-path", name];
    const out = execFileSync("git", args, { stdio: ["ignore", "pipe", "ignore"] });
    const path = decode(out, "git's answer").trim();
    return isAbsolute(path) ? path : join(root, path);
  } catch {
    return null;
  }
}

// The bases the last finished update in this clone settled, from its record (AFTER), by path; null
// when there are none or either file cannot be read: the update then decides every file against
// the branch's record, as before clones kept one.
function localBases(root) {
  const settled = settledPaths(root);
  const path = gitFile(root, AFTER);
  if (settled === null || path === null) return null;
  const what = "the record the last update wrote";
  let record;
  try {
    record = recordOf(decode(readFileSync(path), what).replace(/\r\n/g, "\n"), what);
  } catch {
    return null;
  }
  return new Map(settled.filter((p) => typeof record.files[p] === "string").map((p) => [p, record.files[p]]));
}

/**
 * Removes the list of files the last update settled, so updates decide every file against the
 * branch's record until one finishes. Setup calls it before it writes a new bind. Does nothing
 * outside a git repo.
 */
export function forgetLocalRecord(root) {
  const path = gitFile(root, DONE);
  if (path !== null) rmSync(path, { force: true });
}

function markLocalRecordDone(root, settled) {
  const path = gitFile(root, DONE);
  if (path !== null) writeFileSync(path, JSON.stringify([...settled].sort()));
}

// The paths the done mark lists, or null when it is missing, not a plain file or not a list of
// paths.
function settledPaths(root) {
  const path = gitFile(root, DONE);
  if (path === null || lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) return null;
  let settled;
  try {
    settled = JSON.parse(decode(readFileSync(path), "the done mark"));
  } catch {
    return null;
  }
  return Array.isArray(settled) && settled.every((p) => typeof p === "string") ? settled : null;
}

// Takes `paths` off the done mark's list, so the next update decides them against the branch's
// record; a mark that cannot be read is removed.
function unsettle(root, paths) {
  const settled = settledPaths(root);
  if (settled === null) return forgetLocalRecord(root);
  const kept = settled.filter((p) => !paths.includes(p));
  if (kept.length < settled.length) markLocalRecordDone(root, kept);
}

// The paths among `paths` that git ignores in the repo at `root`. A failed check names none, which
// leaves every base as the branch's record has it.
function gitIgnored(root, paths) {
  if (!paths.length) return [];
  const run = spawnSync("git", ["-C", root, "check-ignore", "-z", "--stdin"], { input: `${paths.join("\0")}\0` });
  if (run.status !== 0) return [];
  return decode(run.stdout, "git's answer").split("\0").filter(Boolean);
}

// `pristine` with the base of each git-ignored file taken from the bases the last update in this
// clone settled. An ignored file stays as it is when the branch changes, so it holds what that
// update left, while a branch cut before it carries an older record. Only paths the branch's
// record or today's render (`theirs`) names, and the repo holds, are taken: git removes an ignored
// file on leaving a branch that tracks it, so a missing one did not stay.
// Returns the record as `bases` and the paths whose base it took as `taken`.
function withLocalBases(root, pristine, theirs) {
  const local = localBases(root);
  if (local === null) return { bases: pristine, taken: [] };
  const named = [...local.keys()].filter((path) => safe(path)
    && (Object.hasOwn(pristine.files, path) || theirs.has(path))
    && existsSync(join(root, ...path.split("/"))));
  const ignored = gitIgnored(root, named);
  if (!ignored.length) return { bases: pristine, taken: [] };
  return { bases: withBases(pristine, ignored.map((path) => [path, local.get(path)])), taken: ignored };
}

// `pristine` with the base of each file whose copy is a text develop's newer record names taken as
// that text, so a file that reached this branch ahead of its record reads as unedited. A file the
// project owns is never read.
function withShippedBases(root, pristine, theirs, { read, owned, version }) {
  const paths = new Set([...Object.keys(pristine.files), ...theirs.keys()]);
  const candidates = [...paths].filter((path) => !isOwned(path, owned));
  return withBases(pristine, [...shippedBases(root, pristine, candidates, { read, version })]);
}

// `pristine` with the base of each [path, text] pair in `bases` replaced.
function withBases(pristine, bases) {
  if (!bases.length) return pristine;
  return { ...pristine, files: sortedObject(new Map([...Object.entries(pristine.files), ...bases])) };
}

// An object with the map's keys in sorted order. defineProperty, since a plain assignment to
// "__proto__" would set the prototype instead.
function sortedObject(map) {
  const object = {};
  for (const key of [...map.keys()].sort()) {
    Object.defineProperty(object, key, { value: map.get(key), enumerable: true, writable: true });
  }
  return object;
}

// The text an object holds for a path, or undefined when it has none or one that is not text.
function textFor(texts, path) {
  const text = isObject(texts) && Object.hasOwn(texts, path) ? texts[path] : undefined;
  return typeof text === "string" ? text : undefined;
}

// Whether `copy`, a file on disk, is the last commit's, and that commit holds no text of the last
// update: its record still names `held`, which an update takes out.
function isPutBack(root, path, { copy, held }) {
  const record = recordAt(root, "HEAD");
  return copy !== null && textAt(root, "HEAD", path)?.replace(/\r\n/g, "\n") === copy
    && [record?.files, record?.held].some((texts) => textFor(texts, path) === held);
}

// The base to put back for one path, or undefined when it had none: the held text of the record
// before the last update when the file is known to hold it, otherwise that record's older base. It
// is known when the copy is that text, or when it is put back, holds all of it and not the text the
// update wrote, `today`. A base newer than the file would hide a change for good, so every case
// that cannot be told, such as a hold before the file is put back, takes the older one.
function baseToKeep(root, before, { path, today }) {
  const [base, held] = [before.files, before.held].map((texts) => textFor(texts, path));
  if (held === undefined || held === today) return base;
  const copy = reader(root)(path);
  if (copy === held) return held;
  const known = today !== undefined && isPutBack(root, path, { copy, held })
    && hasLanded(copy, { base, held }, gitMerge) && !hasLanded(copy, { base: held, held: today }, gitMerge);
  return known ? held : base;
}

// Puts each path's base back to the one baseToKeep picks, for files the last update changed that
// ship in a later PR: a base older than the file reads as unchanged on the next update and moves
// on, while a base newer than the file would hide the change for good. A path that has none loses
// its base, so the next update adds it again. The text each path had is also kept under `held`,
// which the next update takes as the base once it has landed.
export function keepBase(root, paths) {
  const bad = paths.filter((p) => !safe(p));
  if (bad.length) throw new Error(`Refusing paths outside the repo: ${bad.join(", ")}`);
  const current = reader(root)(PRISTINE);
  if (current === null) throw new Error(`${PRISTINE} is missing: this repo was not set up with /bindwright:setup`);
  const saved = gitFile(root, BEFORE);
  const what = "the record of the bases the last update used";
  const previous = saved === null ? null : readState(saved, what);
  if (previous === null) throw new Error("No record from before the last update: run /bindwright:update first");
  const before = recordOf(decode(previous, what).replace(/\r\n/g, "\n"), what);
  const state = recordOf(current, PRISTINE);
  const result = { kept: [], dropped: [] };
  const files = new Map(Object.entries(state.files));
  const held = new Map(Object.entries(isObject(state.held) ? state.held : {}));
  for (const path of paths) {
    // Only the first hold counts: a repeat would read the base already put back.
    if (files.has(path) && !held.has(path)) held.set(path, files.get(path));
    const base = baseToKeep(root, before, { path, today: held.get(path) });
    if (base !== undefined) {
      files.set(path, base);
      result.kept.push(path);
    } else {
      files.delete(path);
      result.dropped.push(path);
    }
  }
  // Sorted as planUpdate writes them, so a base put back lands at its place, not at the end.
  state.files = sortedObject(files);
  if (held.size) state.held = sortedObject(held);
  else delete state.held;
  refuseLinks(root, [PRISTINE]);
  // The record the last update wrote keeps the newer bases, which would undo the hold of a
  // git-ignored file.
  unsettle(root, paths);
  putRecord(root, stateJson(state));
  return result;
}
