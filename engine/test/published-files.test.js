// The published-files check (helper/hooks/published-files.mjs): the names it lists and their kinds,
// that it never walks into .git, node_modules or a linked folder, which folders it reports as
// skipped and unread, and that its command line prints names and never contents.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedFiles } from "../../helper/hooks/published-files.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..",
  "helper", "hooks", "published-files.mjs");

// Every temp folder a test made, removed once the file's tests end.
const made = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// A temp folder holding the given files, each path relative to it, written with the given text.
function folder(layout = {}) {
  const root = mkdtempSync(join(tmpdir(), "bw-published-"));
  made.push(root);
  for (const [path, text] of Object.entries(layout)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

const slashed = (path) => path.replace(/\\/g, "/");
const under = (root, rel) => slashed(root) + "/" + rel;

// One row per name: the kind it is listed as, or null. Each name gets its own folder, since names
// that differ only in case are one file on Windows.
const NAMES = [
  [".env", "env"],
  [".ENV", "env"],
  [".env.local", "env"],
  [".ENV.Production", "env"],
  ["production.env", "env"],
  ["PRODUCTION.ENV", "env"],
  [".env.example", null],
  [".env.production.example", null],
  [".env.sample", null],
  [".env.template", null],
  [".env.dist", null],
  ["example.env", null],
  [".env-prod", "env"],
  [".env~", "env"],
  [".env-example", null],
  ["env.example", null],
  ["env", null],
  [".envrc", null],
  ["dotenv.txt", null],
  [".env.example.bak", "backup"],
  ["site.bak", "backup"],
  ["wp-config.php~", "backup"],
  ["config.php.old", "backup"],
  ["SITE.BAK", "backup"],
  ["schema.sql", null],
  ["0002_add_users.sql", null],
  ["db.sql", "backup"],
  ["shop_dump_2026.sql", "backup"],
  ["DUMP.SQL", "backup"],
  ["data.sql.gz", "backup"],
  ["data.dump.bz2", "backup"],
  ["db.sql.zst", "backup"],
  ["db_backup.gz", "backup"],
  ["site.bak.gz", "backup"],
  ["mysqldump.sql", "backup"],
  ["style.css.gz", null],
  ["data.sqlite", "backup"],
  ["data.sqlite3", "backup"],
  ["data.sqlite.xz", "backup"],
  ["data.sqlite3.7z", "backup"],
  ["data.sqlite.zip", "backup"],
  ["data.sql.tar", null],
  ["data.sql.txt", null],
  ["sql.gz", null],
  ["sqlitebrowser.exe", null],
  ["dumpling.txt", null],
  ["backup.zip", "backup"],
  ["backup-2026.tar.gz", "backup"],
  ["Backup.TAR", "backup"],
  ["backup.tgz", "backup"],
  ["db_1.zip", "backup"],
  ["site-backup.zip", "backup"],
  ["db.7z", "backup"],
  ["database.rar", "backup"],
  ["dump.zip", "backup"],
  ["backups.zip", "backup"],
  ["dbeaver.zip", null],
  ["mydb.zip", null],
  ["dumpster.tar", null],
  ["backup.tar.bz2", "backup"],
  ["db.txz", "backup"],
  ["backup.txt", null],
  [".git", null],
  ["index.js", null],
];

for (const [name, kind] of NAMES) {
  test(name + " is " + (kind ?? "not listed"), () => {
    const kinds = publishedFiles([folder({ [name]: "" })]).found.map((item) => item.kind);
    assert.deepEqual(kinds, kind === null ? [] : [kind]);
  });
}

test(".git folder is listed whole and nothing inside it is read", () => {
  const root = folder({ ".git/config.bak": "x", ".git/HEAD": "ref" });
  assert.deepEqual(publishedFiles([root]).found, [
    { path: under(root, ".git"), kind: "git" },
  ]);
});

test("node_modules and a linked folder are named as skipped, not walked", () => {
  const elsewhere = folder({ ".env": "x" });
  const root = folder({ "node_modules/pkg/.env": "x", "src/.env": "x" });
  symlinkSync(elsewhere, join(root, "storage"), "junction");
  const { found, skipped } = publishedFiles([root]);
  assert.deepEqual(found, [{ path: under(root, "src/.env"), kind: "env" }]);
  assert.deepEqual(skipped, [under(root, "node_modules"), under(root, "storage")]);
});

test("a link that leads nowhere is unread", () => {
  const root = folder();
  symlinkSync(join(root, "gone"), join(root, "storage"), "junction");
  const { skipped, unread } = publishedFiles([root]);
  assert.deepEqual({ skipped, unread }, { skipped: [], unread: [under(root, "storage")] });
});

test("a missing folder and a passed file are unread, a readable folder is not", () => {
  const root = folder({ "plain.txt": "x", "ok/.env": "x" });
  const missing = join(root, "missing");
  const file = join(root, "plain.txt");
  const { unread } = publishedFiles([missing, file, join(root, "ok")]);
  assert.deepEqual(unread, [missing, file].map(slashed).sort());
});

test("two passed folders that overlap list each file once", () => {
  const root = folder({ "a/.env": "x", "a/b/.env.local": "x" });
  const { found } = publishedFiles([root, join(root, "a")]);
  assert.deepEqual(found.map((item) => item.path), [
    under(root, "a/.env"), under(root, "a/b/.env.local"),
  ]);
});

test("the command line prints the path of a .env and never its contents", () => {
  const root = folder({ ".env": "KEY=hidden-1" });
  const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.endsWith("\n"));
  assert.doesNotMatch(run.stdout, /hidden/);
  assert.equal(JSON.parse(run.stdout).found[0].path, under(root, ".env"));
});
