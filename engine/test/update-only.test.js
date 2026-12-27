// --update-only: the files it names are decided as --update decides them, and no other file is written.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { RENAMES } from "../update.js";
import { PRISTINE, STAGING, makeRepo } from "./bound-repo.js";
import { python } from "./python.js";
import { RULE, OTHER, needsPython, engines, older } from "./update-run.js";

const BEFORE = ".git/bindwright-pristine-before.json";
const AFTER = ".git/bindwright-pristine-after.json";
const runs = python ? engines : engines.slice(0, 1);

// Each path holds, and is recorded with, the text the templates had a line ago.
const stale = (paths) => (r) => {
  for (const path of paths) {
    const old = older(r.read(path));
    r.pristine.files[path] = old;
    r.write(path, old);
  }
};

// Commits the whole repo, so that git status afterwards lists only what an update wrote.
function commitAll(repo) {
  const git = (...args) => spawnSync("git", ["-C", repo.at(""), ...args], { encoding: "utf8" });
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "set up");
}

const status = (repo) =>
  spawnSync("git", ["-C", repo.at(""), "status", "--porcelain"], { encoding: "utf8" }).stdout;

// One engine's command with its flags and standard input: the report it prints and its exit status.
function run([cmd, args], flags, input) {
  const out = spawnSync(cmd, [...args, ...flags], { encoding: "utf8", input });
  return { status: out.status, report: JSON.parse(out.stdout) };
}

const pathsIn = (paths) => JSON.stringify({ paths });

// Each engine's result, which must be the same for both.
function assertAlike(outs) {
  assert.deepEqual(outs.at(-1), outs[0], "the two engines report and write alike");
}

test("--update-only writes the named file and no other", needsPython, async () => {
  const want = await makeRepo(() => {});
  const outs = [];
  for (const engine of runs) {
    const repo = await makeRepo(stale([RULE, OTHER]));
    commitAll(repo);
    const pristine = repo.read(PRISTINE);
    const { status: code, report } = run(engine, ["--update-only", repo.at("")], pathsIn([RULE]));
    assert.equal(code, 0);
    assert.deepEqual(report.updated, [RULE]);
    assert.equal(repo.read(RULE), want.read(RULE));
    assert.equal(repo.read(OTHER), older(want.read(OTHER)), "the other file keeps its text");
    assert.equal(repo.read(PRISTINE), pristine, "the record is not written");
    assert.equal(status(repo), ` M ${RULE}\n`);
    outs.push({ report, files: [repo.read(RULE), repo.read(OTHER)] });
    rmSync(repo.at(""), { recursive: true, force: true });
  }
  rmSync(want.at(""), { recursive: true, force: true });
  assertAlike(outs);
});

test("a normal --update after --update-only offers the other file", needsPython, async () => {
  const want = await makeRepo(() => {});
  const outs = [];
  for (const engine of runs) {
    const repo = await makeRepo(stale([RULE, OTHER]));
    commitAll(repo);
    run(engine, ["--update-only", repo.at("")], pathsIn([RULE]));
    const { status: code, report } = run(engine, ["--update", repo.at("")]);
    assert.equal(code, 0);
    assert.ok(report.updated.includes(OTHER), "the other file is still offered");
    assert.ok(!report.updated.includes(RULE), "the named file is not offered again");
    assert.ok(report.unchanged.includes(RULE), "the named file is unchanged");
    assert.equal(repo.read(OTHER), want.read(OTHER));
    outs.push(report);
    rmSync(repo.at(""), { recursive: true, force: true });
  }
  assertAlike(outs);
  rmSync(want.at(""), { recursive: true, force: true });
});

test("--keep-base after --update-only still uses the bases of the last --update", needsPython, async () => {
  const want = await makeRepo(() => {});
  const outs = [];
  for (const engine of runs) {
    const repo = await makeRepo(stale([RULE]));
    commitAll(repo);
    assert.ok(run(engine, ["--update", repo.at("")]).report.updated.includes(RULE));
    const records = [BEFORE, AFTER].map((p) => repo.read(p));
    assert.equal(run(engine, ["--update-only", repo.at("")], pathsIn([RULE])).status, 0);
    assert.deepEqual([BEFORE, AFTER].map((p) => repo.read(p)), records, "both records are left alone");
    const kept = run(engine, ["--keep-base", repo.at("")], pathsIn([RULE])).report;
    assert.deepEqual(kept, { kept: [RULE], dropped: [] });
    assert.equal(JSON.parse(repo.read(PRISTINE)).files[RULE], older(want.read(RULE)));
    outs.push({ kept, record: repo.read(PRISTINE) });
    rmSync(repo.at(""), { recursive: true, force: true });
  }
  assertAlike(outs);
  rmSync(want.at(""), { recursive: true, force: true });
});

test("--update-only stages a file the repo edited in the same lines and leaves the file", needsPython, async () => {
  const outs = [];
  for (const engine of runs) {
    const repo = await makeRepo((r) => {
      const old = older(r.read(RULE));
      r.pristine.files[RULE] = old;
      r.write(RULE, old.replace(/\n$/, "MINE\n"));
    });
    commitAll(repo);
    const ours = repo.read(RULE);
    const first = run(engine, ["--update-only", repo.at("")], pathsIn([RULE]));
    assert.equal(first.status, 0);
    assert.deepEqual(first.report.conflict, [RULE]);
    assert.equal(repo.read(RULE), ours, "the file itself is unchanged");
    assert.match(repo.read(STAGING + RULE), /^<<<<<<< /m, "the staged copy holds the clash");
    const second = run(engine, ["--update-only", repo.at("")], pathsIn([RULE])).report;
    assert.deepEqual(second.skipped, [RULE], "a staged copy that exists is skipped, not rewritten");
    outs.push({ report: first.report, staged: repo.read(STAGING + RULE) });
    rmSync(repo.at(""), { recursive: true, force: true });
  }
  assertAlike(outs);
});

const refusals = [
  ["an unknown path", ["no/such/file.md"]],
  ["constructor", ["constructor"]],
  ["__proto__", ["__proto__"]],
  ["two unknown names", ["nope.md", "constructor"]],
  ["an empty list", []],
];

test("--update-only refuses unknown names and an empty list, and writes nothing", needsPython, async () => {
  const outs = [];
  for (const engine of runs) {
    const repo = await makeRepo(stale([RULE]));
    commitAll(repo);
    const before = [repo.read(RULE), repo.read(PRISTINE), status(repo)];
    const errors = new Map();
    for (const [label, paths] of refusals) {
      const { status: code, report } = run(engine, ["--update-only", repo.at("")], pathsIn(paths));
      assert.notEqual(code, 0, label);
      assert.deepEqual([repo.read(RULE), repo.read(PRISTINE), status(repo)], before, `${label}: nothing written`);
      errors.set(label, report.error);
    }
    assert.match(errors.get("two unknown names"), /nope\.md, constructor/);
    assert.match(errors.get("an empty list"), /No paths given/);
    outs.push([...errors]);
    rmSync(repo.at(""), { recursive: true, force: true });
  }
  assertAlike(outs);
});

// A repo set up before a skill was renamed: its file, with a line of its own, sits at the old path.
const beforeRename = (from, to) => (r) => {
  const old = r.read(to).replace(/close-session/g, "session-close");
  r.pristine.files[from] = old;
  delete r.pristine.files[to];
  rmSync(r.at(dirname(to)), { recursive: true, force: true });
  r.write(from, `${old}MINE\n`);
};

test("--update-only moves a renamed file named by its old path, and its base holds on every later run", needsPython, async () => {
  const [from, to] = Object.entries(RENAMES)[0];
  const want = await makeRepo(() => {});
  const outs = [];
  for (const engine of runs) {
    const repo = await makeRepo(beforeRename(from, to));
    commitAll(repo);
    const pristine = repo.read(PRISTINE);
    const only = () => run(engine, ["--update-only", repo.at("")], pathsIn([from])).report;
    const first = only();
    assert.deepEqual([first.renamed, first.merged], [[[from, to]], [to]]);
    const merged = repo.read(to);
    assert.equal(merged, `${want.read(to)}MINE\n`, "today's text with the repo's own line");
    assert.equal(repo.peek(from), null, "the old copy is removed");
    assert.equal(repo.read(PRISTINE), pristine, "the record keeps the old path");
    const second = only();
    assert.deepEqual([second.merged, second.staged, second.deleted], [[to], [], []], "still merged on a second run");
    const next = run(engine, ["--update", repo.at("")]).report;
    assert.ok(next.merged.includes(to) && !next.deleted.includes(from), "a normal update merges it too");
    assert.equal(repo.read(to), merged);
    const { files } = JSON.parse(repo.read(PRISTINE));
    assert.deepEqual([files[to], from in files], [want.read(to), false], "the record now names the new path");
    outs.push({ first, second, next });
    rmSync(repo.at(""), { recursive: true, force: true });
  }
  rmSync(want.at(""), { recursive: true, force: true });
  assertAlike(outs);
});

test("--update-only wins over --update when both are given", needsPython, async () => {
  for (const engine of runs) {
    const repo = await makeRepo(stale([RULE, OTHER]));
    commitAll(repo);
    const { report } = run(engine, ["--update", repo.at(""), "--update-only", repo.at("")], pathsIn([RULE]));
    assert.deepEqual(report.updated, [RULE]);
    assert.equal(status(repo), ` M ${RULE}\n`);
    rmSync(repo.at(""), { recursive: true, force: true });
  }
});
