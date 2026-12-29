// Lists the files that must never be published on a public website, found by name only in the
// folders given. It never opens a listed file, reads a file's contents, writes anything or uses the
// network. A link is judged by its own name, and a linked folder is named as skipped.
//
//   node published-files.mjs <folder> [<folder> ...]
//
// Prints one JSON line for /bindwright:doctor: {"found": [...], "skipped": [...],
// "unread": [...]}. Node 18+.

import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Listed whole and never read: git's own files are the repo's internals, not the site's.
const GIT_FOLDER = ".git";
// Installed packages, whose names are not the project's own files.
const SKIPPED_FOLDER = "node_modules";
// An env file with one of these name parts is a template, which holds no live secret.
const PLACEHOLDER_PARTS = new Set(["example", "sample", "template", "dist"]);
const ENV_NAME = /^\.env($|\P{L})|\.env$/u;
// What editors and hand-made copies leave beside a file, and database files and dumps.
const BACKUP_NAME =
  /(~|\.(bak|old|orig|save|swp|dump|sqlite3?))$|\.(bak|sql|dump|sqlite3?)\.(gz|bz2|xz|zst|zip|7z)$/;
// Archives and plain SQL are often meant to be there (a download, a schema, a migration), so they
// count only when a word of the name says backup: "mysqldump.sql" does, "dbeaver.zip" does not.
const ARCHIVE_OR_SQL_NAME = /\.(sql|zip|7z|rar|tar|tgz|tbz2|txz|gz|bz2|xz|zst)$/;
const BACKUP_WORD = /((^|\P{L})(backups?|db|databases?)|dumps?)\P{L}/u;

const slashed = (path) => path.replace(/\\/g, "/");

// The folder base with name after one forward slash, whether or not base already ends in one.
const joinShown = (base, name) => (base.endsWith("/") ? base + name : base + "/" + name);

// The kind a file of this name is listed as, or null. Letter case never matters.
function fileKind(name) {
  const lower = name.toLowerCase();
  if (isEnvName(lower)) return "env";
  return isBackupName(lower) ? "backup" : null;
}

function isEnvName(lower) {
  return ENV_NAME.test(lower) && !lower.split(/\P{L}/u).some((part) => PLACEHOLDER_PARTS.has(part));
}

function isBackupName(lower) {
  if (BACKUP_NAME.test(lower)) return true;
  return ARCHIVE_OR_SQL_NAME.test(lower) && BACKUP_WORD.test(lower);
}

// One entry of a walk: its path as shown, and its real path, where the walk reads it.
function childOf(dir, name) {
  return { name, shown: joinShown(dir.shown, name), real: join(dir.real, name) };
}

function visitDirectory(child, pending, scan) {
  if (child.name === GIT_FOLDER) scan.found.push({ path: child.shown, kind: "git" });
  else if (child.name === SKIPPED_FOLDER) scan.skipped.push(child.shown);
  else pending.push(child);
}

function visitFile(child, scan) {
  const kind = fileKind(child.name);
  if (kind !== null) scan.found.push({ path: child.shown, kind });
}

// A linked folder is not walked. A link that cannot be resolved here may be a folder on the server,
// so it counts as unread, beside what its own name says.
function visitLink(child, scan) {
  try {
    if (statSync(child.real).isDirectory()) {
      scan.skipped.push(child.shown);
      return;
    }
  } catch {
    scan.unread.push(child.shown);
  }
  visitFile(child, scan);
}

// Reads one folder: its subfolders join pending, and what it holds joins the lists of scan.
function visitFolder(dir, pending, scan) {
  let entries;
  try {
    entries = readdirSync(dir.real, { withFileTypes: true });
  } catch {
    scan.unread.push(dir.shown);
    return;
  }
  for (const entry of entries) {
    const child = childOf(dir, entry.name);
    if (entry.isDirectory()) visitDirectory(child, pending, scan);
    else if (entry.isSymbolicLink()) visitLink(child, scan);
    else visitFile(child, scan);
  }
}

// Walks folder into the lists of scan. seen holds the real paths already walked, so folders that
// overlap are walked once.
function scanFolder(folder, seen, scan) {
  let real;
  try {
    real = realpathSync(folder);
  } catch {
    scan.unread.push(slashed(folder));
    return;
  }
  const pending = [{ shown: slashed(folder), real }];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (seen.has(dir.real)) continue;
    seen.add(dir.real);
    visitFolder(dir, pending, scan);
  }
}

const byPath = (a, b) => (a.path < b.path ? -1 : Number(a.path > b.path));
const sortedOnce = (paths) => [...new Set(paths)].sort();

/**
 * The files named like an env file or a backup and the `.git` folders in `folders`, each with its
 * kind, the folders not looked into (linked ones and node_modules), and those that cannot be read.
 * @param {string[]} folders
 * @returns {{found: {path: string, kind: string}[], skipped: string[], unread: string[]}}
 */
export function publishedFiles(folders) {
  const seen = new Set();
  const scan = { found: [], skipped: [], unread: [] };
  for (const folder of folders) scanFolder(folder, seen, scan);
  return {
    found: scan.found.sort(byPath),
    skipped: sortedOnce(scan.skipped),
    unread: sortedOnce(scan.unread),
  };
}

function isEntry() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (process.argv[1] && isEntry()) {
  process.stdout.write(JSON.stringify(publishedFiles(process.argv.slice(2))) + "\n");
}
