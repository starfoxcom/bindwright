// /bindwright:update on a branch whose bind record is older than the record the clone's last update
// kept in git's folder: a git-ignored file, which stays as it is across branches, takes its base from
// that record, while a tracked file keeps the branch's. The clone's record counts for the files its
// finished update settled, less those held back since, and for one whose copy shows it holds that
// record's changes; setup sets it aside.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { PRISTINE, STAGING, makeRepo } from "./bound-repo.js";
import { python } from "./python.js";
import { RULE, OTHER, needsPython, update, engines, older } from "./update-run.js";

const AFTER = ".git/bindwright-pristine-after.json";
const DONE = ".git/bindwright-pristine-after.done";
// A file its owner cannot write is still writable for root.
const canLockFile = process.getuid?.() !== 0;

const TITLE = "a git-ignored file takes its base from the clone's last update, a tracked one from the branch";

test(TITLE, needsPython, async () => {
  // OTHER stands for a bound file the project ignores, as .claude/settings.local.json often is.
  // Both files hold today's text plus an edit of the project's own; the branch's record is older.
  const { repo, out } = await update((r) => {
    r.write(".gitignore", `${OTHER}\n`);
    r.write(AFTER, JSON.stringify(r.pristine));
    r.write(DONE, JSON.stringify([OTHER]));
    for (const path of [RULE, OTHER]) {
      r.pristine.files[path] = older(r.read(path));
      r.write(path, `${r.read(path)}Our own line.\n`);
    }
  });
  assert.ok(out.unchanged.includes(OTHER), JSON.stringify(out));
  assert.equal(repo.peek(STAGING + OTHER), null, "nothing staged for the ignored file");
  assert.ok(!out.unchanged.includes(RULE), "the tracked file is decided against the branch's record");
  rmSync(repo.at(""), { recursive: true, force: true });
});

// RULE and OTHER (ignored) hold an older text, recorded as their base, so an update brings both
// to today's text; RULE is written before OTHER.
const behind = (r) => {
  r.write(".gitignore", `${OTHER}\n`);
  for (const path of [RULE, OTHER]) {
    const today = r.read(path);
    r.pristine.files[path] = older(today);
    r.write(path, older(today));
  }
};

// Each case leaves the clone's record newer or older than the ignored file, then runs the update
// that must still decide OTHER against the branch's record; `expect` is OTHER's outcome there.
const CASES = [
  {
    name: "an update that stopped before the ignored file leaves it to the next one",
    skip: !canLockFile && "needs a file its owner cannot write",
    // An earlier update finished with this record, so its done mark is in place.
    change(r) {
      behind(r);
      r.write(AFTER, JSON.stringify(r.pristine));
      r.write(DONE, JSON.stringify([OTHER]));
    },
    before(repo, run) {
      chmodSync(repo.at(RULE), 0o444);
      const stopped = run(["--update", repo.at("")]);
      chmodSync(repo.at(RULE), 0o644);
      assert.ok(stopped.error, "the update stops at the read-only file");
      assert.equal(repo.peek(DONE), null, "the stopped update leaves no done mark");
    },
    expect: "updated",
  },
  {
    name: "a tracked file's base held back leaves it in use for the ignored file",
    // The branch's record is older for OTHER, which holds today's text plus an edit of ours.
    change: behind,
    before(repo, run) {
      const rule = repo.read(RULE);
      const other = repo.read(OTHER);
      run(["--update", repo.at("")]);
      repo.write(RULE, older(rule));
      assert.deepEqual(run(["--keep-base", repo.at("")], JSON.stringify({ paths: [RULE] })).kept, [RULE]);
      const record = JSON.parse(repo.read(PRISTINE));
      record.files[OTHER] = older(other);
      repo.write(PRISTINE, JSON.stringify(record));
      repo.write(OTHER, `${other}Our own line.\n`);
    },
    expect: "unchanged",
  },
  {
    name: "a base held back for a later PR comes again",
    change: behind,
    before(repo, run) {
      const today = repo.read(OTHER);
      assert.ok(run(["--update", repo.at("")]).updated.includes(OTHER));
      repo.write(OTHER, older(today));
      assert.deepEqual(run(["--keep-base", repo.at("")], JSON.stringify({ paths: [OTHER] })).kept, [OTHER]);
    },
    expect: "updated",
  },
  {
    name: "a setup run again replaces the clone's record",
    change(r) {
      r.write(".gitignore", `${OTHER}\n`);
      const earlier = structuredClone(r.pristine);
      earlier.files[OTHER] = older(r.read(OTHER));
      r.write(AFTER, JSON.stringify(earlier));
      r.write(DONE, JSON.stringify([OTHER]));
      r.write(OTHER, `${r.read(OTHER)}Our own line.\n`);
    },
    before(repo, run) {
      const answers = repo.read(".bindwright/project.json");
      rmSync(repo.at(PRISTINE));
      const written = run(["--write", repo.at(""), "--year", "2026"], answers).written;
      assert.ok(written.includes(PRISTINE), JSON.stringify(written));
      // Setup's merge step settles the copies it staged for the files the repo already has.
      rmSync(repo.at(STAGING), { recursive: true, force: true });
    },
    expect: "unchanged",
  },
  {
    name: "an ignored file git removed on a branch change is not used",
    // The last update ran where OTHER is tracked; this branch ignores it and its record lacks it.
    change(r) {
      r.write(".gitignore", `${OTHER}\n`);
      r.write(AFTER, JSON.stringify(r.pristine));
      r.write(DONE, JSON.stringify([OTHER]));
      delete r.pristine.files[OTHER];
      rmSync(r.at(OTHER));
    },
    before() {},
    expect: "added",
  },
  {
    name: "an ignored file held back against the clone's base comes again cleanly",
    // OTHER holds the clone's base, one line short of today's; the branch's record ends in a line
    // neither has, so a hold that put the branch's base back would end in a clash.
    change(r) {
      r.write(".gitignore", `${OTHER}\n`);
      const clone = structuredClone(r.pristine);
      clone.files[OTHER] = older(r.read(OTHER));
      r.write(AFTER, JSON.stringify(clone));
      r.write(DONE, JSON.stringify([OTHER]));
      r.pristine.files[OTHER] = `${clone.files[OTHER]}An old line.\n`;
      r.write(OTHER, clone.files[OTHER]);
    },
    before(repo, run) {
      const base = repo.read(OTHER);
      assert.ok(run(["--update", repo.at("")]).updated.includes(OTHER));
      repo.write(OTHER, base);
      assert.deepEqual(run(["--keep-base", repo.at("")], JSON.stringify({ paths: [OTHER] })).kept, [OTHER]);
    },
    expect: "updated",
  },
  {
    name: "an ignored file left in conflict is decided again on a branch from the base",
    change(r) {
      r.write(".gitignore", `${OTHER}\n`);
      const base = older(r.read(OTHER));
      r.pristine.files[OTHER] = base;
      r.write(OTHER, `${base}Our own line.\n`);
    },
    before(repo, run) {
      const record = repo.read(PRISTINE);
      assert.ok(run(["--update", repo.at("")]).conflict.includes(OTHER));
      rmSync(repo.at(STAGING), { recursive: true, force: true });
      repo.write(PRISTINE, record);
    },
    expect: "conflict",
  },
  {
    name: "an ignored file the branch's record already called current is not vouched for",
    // The update to today's text ran in another clone: the record has it, this copy does not.
    change(r) {
      r.write(".gitignore", `${OTHER}\n`);
      r.write(OTHER, older(r.read(OTHER)));
    },
    before(repo, run) {
      const copy = repo.read(OTHER);
      assert.ok(run(["--update", repo.at("")]).unchanged.includes(OTHER));
      const record = JSON.parse(repo.read(PRISTINE));
      record.files[OTHER] = copy;
      repo.write(PRISTINE, JSON.stringify(record));
    },
    expect: "updated",
  },
  {
    name: "an ignored file decided on the clone's base stays listed for the next update",
    // As the first test: OTHER holds today's text plus our line, the branch's record is older.
    change(r) {
      r.write(".gitignore", `${OTHER}\n`);
      r.write(AFTER, JSON.stringify(r.pristine));
      r.write(DONE, JSON.stringify([OTHER]));
      r.pristine.files[OTHER] = older(r.read(OTHER));
      r.write(OTHER, `${r.read(OTHER)}Our own line.\n`);
    },
    before(repo, run) {
      const record = repo.read(PRISTINE);
      assert.ok(run(["--update", repo.at("")]).unchanged.includes(OTHER));
      repo.write(PRISTINE, record);
    },
    expect: "unchanged",
  },
];

// Each row is a copy the clone's last update left as it was, unsettled, on a branch whose record is
// from before that update. In that release (today's text) the line OLD went from above LINE, which
// the project has replaced by a line of its own. A copy that took the release clashes against the
// branch's record; one that did not gets the release from that record, which the clone's would hide.
const LINE = 2;
const START = "A test is code the project pays for";
const OLD = "An old rule.";
const splice = (text, at, remove, ...lines) => text.split("\n").toSpliced(at, remove, ...lines).join("\n");
const withOld = (text) => splice(text, LINE, 0, OLD);
// LINE's place in a text that may hold OLD, or the line under it, above it.
const edited = (text) => splice(text, text.split("\n").findIndex((line) => line.startsWith(START)), 1, "Our own line.");
const movedUp = (text) => splice(splice(text, LINE + 2, 1), LINE, 0, text.split("\n")[LINE + 2]);
const RECEIVED = [
  { name: "that took the release is decided against the clone's record", copy: edited, expect: "unchanged" },
  { name: "that never took the release is not", copy: (text) => edited(withOld(text)), expect: "merged" },
  {
    name: "that took a part of the release is not",
    branch: (text) => withOld(older(text)), copy: (text) => edited(older(text)), expect: "merged",
  },
  {
    name: "that never took a release that only moved a line is not",
    branch: movedUp, copy: (text) => edited(movedUp(text)), expect: "merged",
  },
];

for (const { name, branch = withOld, copy, expect } of RECEIVED) {
  CASES.push({
    name: `an edited copy ${name}`,
    change(r) {
      const today = r.read(OTHER);
      r.write(".gitignore", `${OTHER}\n`);
      r.write(AFTER, JSON.stringify(r.pristine));
      r.write(DONE, "[]");
      r.pristine.files[OTHER] = branch(today);
      r.write(OTHER, copy(today));
    },
    before() {},
    expect,
  });
}

for (const { name, skip, change, before, expect } of CASES) {
  test(`the clone's record: ${name}`, { skip: needsPython.skip || skip }, async () => {
    const outs = [];
    for (const [cmd, args] of python ? engines : engines.slice(0, 1)) {
      const repo = await makeRepo(change);
      const run = (flags, input) =>
        JSON.parse(spawnSync(cmd, [...args, ...flags], { encoding: "utf8", input }).stdout);
      before(repo, run);
      const out = run(["--update", repo.at("")]);
      assert.ok(out[expect]?.includes(OTHER), `${cmd}: ${JSON.stringify(out)}`);
      const staged = repo.peek(STAGING + OTHER) !== null;
      assert.equal(staged, expect === "conflict", `${cmd}: the ignored file is staged only for a clash`);
      assert.notEqual(repo.peek(DONE), null, `${cmd}: a finished update leaves the done mark`);
      outs.push([out, repo.read(OTHER)]);
      rmSync(repo.at(""), { recursive: true, force: true });
    }
    if (outs.length === 2) assert.deepEqual(outs[1], outs[0], "the two engines report and write alike");
  });
}
