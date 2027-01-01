// The template texts another branch's bind record names, for an update on a branch whose own record
// trails its files: a workflow file ships to main in a PR of its own, which leaves main's record as
// it was, while develop's record keeps that file's text. As ucf reads a config file that matches any
// version its package shipped, a copy equal to such a text is unedited. The Python twin is shipped.py.

import { execFileSync } from "node:child_process";
import { SEMVER, compareVersions } from "./releases.js";
import { MAX_DEPTH, depthOf } from "./setupcode.js";

// The branch every update lands on under gitflow, as the last fetch left it.
const UPDATED_BRANCH = "refs/remotes/origin/develop";
const RECORD = ".bindwright/pristine.json";
const MAX_BYTES = 64 * 1024 * 1024;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// Strict UTF-8 that keeps a byte order mark, as Python's decoder does, so JSON refuses it.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The text of the file at `path` in the commit `rev` names, or null when it has none or cannot be read. */
export function textAt(root, rev, path) {
  try {
    // cat-file prints the blob as stored: no filter or text conversion of the repo's runs.
    return utf8.decode(execFileSync("git", ["-C", root, "cat-file", "blob", `${rev}:./${path}`], {
      stdio: ["ignore", "pipe", "ignore"], maxBuffer: MAX_BYTES,
    }));
  } catch {
    return null;
  }
}

// The bind record on that branch, or null when there is none or it cannot be read: the update then
// decides every file against its own branch's record.
function branchRecord(root) {
  const text = textAt(root, UPDATED_BRANCH, RECORD);
  if (text === null) return null;
  let record;
  try {
    record = depthOf(text) > MAX_DEPTH ? null : JSON.parse(text);
  } catch {
    return null;
  }
  return isObject(record) && isObject(record.files) ? record : null;
}

// Whether `record` comes from a later release than `own` and not from one after `today`, whose text
// an update to `today` would take back.
function isBetween(record, own, today) {
  const versions = [own.version, record.version, today];
  if (!versions.every((v) => typeof v === "string")) return false;
  const [from, at, to] = versions.map((v) => v.replace(/^v+/, ""));
  if (![from, at, to].every((v) => SEMVER.test(v))) return false;
  return compareVersions(from, at) < 0 && compareVersions(at, to) <= 0;
}

/**
 * The base of each file among `paths` whose copy equals, to the character, a text the updated
 * branch's newer record names for it: the file's base there, or the text held back for a later PR.
 * `own` is this branch's record, `version` today's and `read(path)` the repo's text or null.
 * Returns a Map of path to text.
 */
export function shippedBases(root, own, paths, { read, version }) {
  const record = branchRecord(root);
  if (record === null || !isBetween(record, own, version)) return new Map();
  const sources = [record.files, record.held].filter(isObject);
  const bases = new Map();
  for (const path of paths) {
    const texts = sources.filter((source) => Object.hasOwn(source, path)).map((source) => source[path]);
    if (!texts.length) continue;
    const ours = read(path);
    if (ours !== null && texts.includes(ours)) bases.set(path, ours);
  }
  return bases;
}
