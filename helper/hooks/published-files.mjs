// Lists the files that must never be published on a public website, found by name only in the
// folders given. It never opens a listed file, reads a file's contents, writes anything or uses the
// network. Links are not followed: a link is judged by its own name, as a file.
//
//   node published-files.mjs <folder> [<folder> ...]
//
// Prints one JSON line for /bindwright:doctor: {"found": [...], "unread": [...]}. Node 18+.

import { spawnSync } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Listed whole and never read: git's own files are the repo's internals, not the site's.
const GIT_FOLDER = ".git";
// Installed packages, whose names are not the project's own files.
const SKIPPED_FOLDER = "node_modules";
// An env file with one of these name parts is a template, which holds no live secret.
const PLACEHOLDER_PARTS = new Set(["example", "sample", "template", "dist"]);
const BACKUP_NAME = /\.(bak|dump|sqlite3?)$|\.(sql|dump|sqlite3?)\.(gz|bz2|xz|zip|7z)$/;
// Archives and plain SQL are often meant to be there (a download, a schema, a migration), so they
// count only when a whole word of the name says backup: "dbeaver.zip" does not.
const ARCHIVE_OR_SQL_NAME = /\.(sql|zip|tar|tar\.gz|tgz|7z|rar)$/;
const BACKUP_WORD = /(^|\P{L})(backup|db|database|dump)\P{L}/u;
// A large repo can list more files than the default buffer holds.
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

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
  const isNamed = lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env");
  return isNamed && !lower.split(".").some((part) => PLACEHOLDER_PARTS.has(part));
}

function isBackupName(lower) {
  if (BACKUP_NAME.test(lower)) return true;
  return ARCHIVE_OR_SQL_NAME.test(lower) && BACKUP_WORD.test(lower);
}

// One entry of a walk: its path as shown, its real path (where the walk reads it), and its path
// relative to the folder passed, which is how git's file list names it.
function childOf(dir, name) {
  return {
    name,
    shown: joinShown(dir.shown, name),
    real: join(dir.real, name),
    rel: dir.rel ? dir.rel + "/" + name : name,
  };
}

// A .git folder is listed and not walked; a node_modules folder is not walked.
function visitDirectory(child, pending, scan) {
  if (child.name === GIT_FOLDER) {
    scan.listed.push({ path: child.shown, kind: "git", rel: child.rel });
  } else if (child.name !== SKIPPED_FOLDER) {
    pending.push(child);
  }
}

function visitFile(child, scan) {
  const kind = fileKind(child.name);
  if (kind !== null) scan.listed.push({ path: child.shown, kind, rel: child.rel });
}

// Reads one folder: its subfolders join pending, its listed files join scan.listed.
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
    else visitFile(child, scan);
  }
}

// The listed entries under folder and the folders in it that cannot be read. seen holds the real
// paths already walked, so folders that overlap are walked once.
function scanFolder(folder, seen) {
  const scan = { listed: [], unread: [] };
  let real;
  try {
    real = realpathSync(folder);
  } catch {
    scan.unread.push(slashed(folder));
    return scan;
  }
  const pending = [{ shown: slashed(folder), real, rel: "" }];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (!seen.has(dir.real)) {
      seen.add(dir.real);
      visitFolder(dir, pending, scan);
    }
  }
  return scan;
}

// The paths git tracks under folder, relative to it, or null when git cannot list them.
function trackedPaths(folder) {
  const result = spawnSync("git", ["-C", folder, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) return null;
  return new Set(result.stdout.split("\0"));
}

// Whether git tracks an entry. A .git folder is never reported as a tracked file.
function trackedFlag(item, tracked) {
  if (item.kind === "git") return false;
  return tracked === null ? null : tracked.has(item.rel);
}

// The listed items of one passed folder, each with its tracked flag. Git is asked once, and only
// when the folder holds an item.
function withTracked(folder, listed) {
  if (listed.length === 0) return [];
  const tracked = trackedPaths(folder);
  return listed.map((item) => ({
    path: item.path,
    kind: item.kind,
    isTracked: trackedFlag(item, tracked),
  }));
}

const byPath = (a, b) => (a.path < b.path ? -1 : Number(a.path > b.path));

/**
 * The files named like an env file or a backup in folders, sorted by path, each with its kind and
 * whether git tracks it (null outside any repo), and the folders that cannot be read, sorted.
 * @param {string[]} folders
 * @returns {{found: {path: string, kind: string, isTracked: boolean | null}[], unread: string[]}}
 */
export function publishedFiles(folders) {
  const seen = new Set();
  const found = [];
  const unread = new Set();
  for (const folder of folders) {
    const scan = scanFolder(folder, seen);
    for (const path of scan.unread) unread.add(path);
    found.push(...withTracked(folder, scan.listed));
  }
  return { found: found.sort(byPath), unread: [...unread].sort() };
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
