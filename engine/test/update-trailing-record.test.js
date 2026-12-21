// /bindwright:update on a branch whose files are ahead of its bind record, as main is after a
// workflow file shipped there in a PR of its own: a copy equal to a text develop's newer record names
// is unedited and takes today's text, while anything else is still merged against the branch's record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { PRISTINE, STAGING, makeRepo } from "./bound-repo.js";
import { python } from "./python.js";
import { RULE, needsPython, engines } from "./update-run.js";

// Three releases' texts that differ in the same line, so a merge against the wrong base clashes.
const lastLine = (text, line) => text.replace(/\n[^\n]+\n$/, `\n${line}\n`);
const oldest = (today) => lastLine(today, "The oldest release's line.");
const shipped = (today) => lastLine(today, "The shipped release's line.");

function git(repo, args, input) {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  const run = spawnSync("git", [...identity, ...args], { cwd: repo.at(""), encoding: "utf8", input });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}

// Makes origin/develop a commit that holds only a bind record of this text, as a fetch would leave it.
function fetchedDevelop(repo, text) {
  const blob = git(repo, ["hash-object", "-w", "--stdin"], text);
  const [folder, name] = PRISTINE.split("/");
  const inner = git(repo, ["mktree"], `100644 blob ${blob}\t${name}\n`);
  const tree = git(repo, ["mktree"], `040000 tree ${inner}\t${folder}\n`);
  git(repo, ["update-ref", "refs/remotes/origin/develop", git(repo, ["commit-tree", tree, "-m", "develop"])]);
}

// The branch's record is at 0.0.1 with the oldest text as RULE's base; `copy` is RULE's text in the
// repo and `develop` what develop's record holds, both made from today's text.
const CASES = [
  {
    name: "the text develop holds back for a later PR is unedited",
    copy: shipped,
    develop: (today) => ({ version: "0.0.2", files: { [RULE]: oldest(today) }, held: { [RULE]: shipped(today) } }),
    expect: "updated",
  },
  {
    name: "the base develop keeps under a newer held text is unedited",
    copy: shipped,
    develop: (today) => ({ version: "0.0.2", files: { [RULE]: shipped(today) }, held: { [RULE]: today } }),
    expect: "updated",
  },
  {
    name: "a shipped text with an edit of the project's own still clashes",
    copy: (today) => `${shipped(today)}Our own line.\n`,
    develop: (today) => ({ version: "0.0.2", files: { [RULE]: shipped(today) } }),
    expect: "conflict",
  },
  {
    name: "a record no newer than the branch's names no shipped text",
    copy: shipped,
    develop: (today) => ({ version: "0.0.1", files: { [RULE]: shipped(today) } }),
    expect: "conflict",
  },
  {
    name: "a record from a later release than the plugin's names no shipped text",
    copy: shipped,
    develop: (today) => ({ version: "999.0.0", files: { [RULE]: shipped(today) } }),
    expect: "conflict",
  },
  {
    name: "a file the project owns is not read, whatever its bytes",
    owned: true,
    develop: (today) => ({ version: "0.0.2", files: { [RULE]: shipped(today) } }),
    expect: "owned",
  },
];

// A record that names RULE's shipped text, with `extra` members, and the text `spelled` makes of it.
// The two JSON parsers read each of these apart, so the engines settle on one answer.
const malformed = (name, { extra = {}, spelled = (json) => json, expect = "conflict" }) => ({
  name,
  copy: shipped,
  develop: (today) => ({ version: "0.0.2", files: { [RULE]: shipped(today) }, ...extra }),
  spelled,
  expect,
});
const withYear = (value) => (json) => json.replace(/}$/, `,"year":${value}}`);
const CASES_OF_BAD_RECORDS = [
  malformed("a byte order mark names no shipped text", { spelled: (json) => `\uFEFF${json}` }),
  malformed("a NaN names no shipped text", { spelled: withYear("NaN") }),
  malformed("nesting past Python's limit names no shipped text", {
    spelled: withYear("[".repeat(100_000) + "]".repeat(100_000)),
  }),
  malformed("a version in an array names no shipped text", { extra: { version: ["0.0.2"] } }),
  malformed("a version part past 15 digits names no shipped text", { extra: { version: `0.0.${"9".repeat(16)}` } }),
  malformed("a record over 64 MB names no shipped text", { spelled: (json) => json + " ".repeat(64 * 1024 * 1024) }),
  malformed("a number too long for Python's int is still read", {
    spelled: withYear("9".repeat(5000)), expect: "updated",
  }),
];

for (const { name, copy, owned, develop, spelled = (json) => json, expect } of [...CASES, ...CASES_OF_BAD_RECORDS]) {
  test(`develop's record: ${name}`, needsPython, async () => {
    const outs = [];
    for (const [cmd, args] of python ? engines : engines.slice(0, 1)) {
      let today;
      const repo = await makeRepo((r) => {
        today = r.read(RULE);
        r.pristine.files[RULE] = oldest(today);
        if (owned) r.write(".bindwright/owned", `${RULE}\n`);
        else r.write(RULE, copy(today));
      });
      if (owned) writeFileSync(repo.at(RULE), Buffer.from([0xff, 0xfe, 0x00]));
      fetchedDevelop(repo, spelled(JSON.stringify(develop(today))));
      const out = JSON.parse(spawnSync(cmd, [...args, "--update", repo.at("")], { encoding: "utf8" }).stdout);
      assert.ok(out[expect]?.includes(RULE), `${cmd}: ${JSON.stringify(out)}`);
      if (expect === "updated") {
        assert.equal(repo.read(RULE), today, `${cmd}: the file holds today's text`);
        assert.equal(repo.peek(STAGING + RULE), null, `${cmd}: nothing is staged for it`);
      }
      outs.push(out);
      rmSync(repo.at(""), { recursive: true, force: true });
    }
    if (outs.length === 2) assert.deepEqual(outs[1], outs[0], "the two engines report alike");
  });
}
