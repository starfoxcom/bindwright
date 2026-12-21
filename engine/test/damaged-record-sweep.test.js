// The Node engine and its Python twin read develop's bind record with parsers of their own, so a
// malformed record is where the two could part. A seeded sweep damages one good record in many ways
// and holds both to the same answer: replay a failure with DAMAGED_RECORD_SEED=<the seed it prints>.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shippedBases } from "../shipped.js";
import { engine } from "./both-engines.js";
import { python } from "./python.js";

const RECORDS = 60;
const [RULE, HELD] = [".claude/rules/git.md", ".github/workflows/claude-code-review.yml"];
const TEXT = "The shipped text, with \u00e9 and \u{1f600}.\n";
const OWN = { version: "0.0.1", files: {} };
const PATHS = [RULE, HELD, "__proto__"];
const TODAY = "0.0.3";
const GOOD = { version: "0.0.2", year: 2026, files: { [RULE]: TEXT, other: "text" }, held: { [HELD]: TEXT } };

// Values and bytes the two parsers are known to treat apart, beside plain ones.
const VALUES = ["null", "true", "0", "-0", "1e999", "NaN", "Infinity", "[]", "{}", '""', '"v0.0.2"', '"0.0.2-rc.1"',
  '"\\ud800"', '"0.0.2\\u0000"', "9".repeat(400), JSON.stringify(TEXT), `{"${RULE}":${JSON.stringify(TEXT)}}`];
const BYTES = ["\ufeff", "\u0000", "\u00a0", "\u2028", "\t", "\n", "\\", "\\u00e", "\\x41", '"', "'", "{", "}", "[",
  "]", ",", ":", "/*", "//", "+", "1", ".", "e"].map((text) => Buffer.from(text));
const NOT_UTF8 = [[0xff], [0xc3], [0xed, 0xa0, 0x80], [0xc0, 0xaf]].map((bytes) => Buffer.from(bytes));

// A small seeded generator (mulberry32): the same seed gives the same records on every computer.
function randomFrom(seed) {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

// The good record with one member replaced by, or repeated with, another value: often still JSON.
function withOtherMember(random) {
  const members = Object.entries(GOOD).map(([key, value]) => [key, JSON.stringify(value)]);
  const [key] = members[random(members.length)];
  const value = VALUES[random(VALUES.length)];
  const kept = random(2) ? members : members.filter(([name]) => name !== key);
  kept.splice(random(kept.length + 1), 0, [key, value]);
  return Buffer.from(`{${kept.map(([name, text]) => `${JSON.stringify(name)}:${text}`).join(",")}}`);
}

// `record` with a stretch of bytes cut out, or others put in.
function withOtherBytes(record, random) {
  // The first byte gets more than its share: a byte order mark counts only there.
  const at = random(4) === 0 ? 0 : random(record.length + 1);
  if (random(3) === 0) return Buffer.concat([record.subarray(0, at), record.subarray(at + 1 + random(12))]);
  const added = random(5) === 0 ? NOT_UTF8[random(NOT_UTF8.length)] : BYTES[random(BYTES.length)];
  return Buffer.concat([record.subarray(0, at), added, record.subarray(at)]);
}

function damaged(random) {
  const isMemberSwap = random(2) === 0;
  let record = isMemberSwap ? withOtherMember(random) : Buffer.from(JSON.stringify(GOOD));
  const cuts = isMemberSwap ? random(2) : 1 + random(2);
  for (let left = cuts; left > 0; left -= 1) record = withOtherBytes(record, random);
  return record;
}

// Makes `root` a repo whose origin/develop holds each record in a folder of its own, in one go.
function writeRepo(root, records) {
  const parts = ["commit refs/remotes/origin/develop\ncommitter Test <test@example.com> 0 +0000\ndata 0\n"];
  records.forEach((record, at) => {
    mkdirSync(join(root, String(at)));
    parts.push(`M 100644 inline ${at}/.bindwright/pristine.json\ndata ${record.length}\n`, record, "\n");
  });
  const input = Buffer.concat(parts.map((part) => Buffer.from(part)));
  for (const [args, stdin] of [[["init", "-q"]], [["fast-import", "--quiet"], input]]) {
    const run = spawnSync("git", args, { cwd: root, input: stdin, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
  }
}

// An error is an answer of its own on both sides, worded apart so two of them never match: the
// failure then names the record behind it.
const PYTHON_READER = `
import json, sys
sys.path.insert(0, sys.argv[1])
from shipped import shipped_bases
case = json.load(sys.stdin.buffer)
answers = []
for folder in case["folders"]:
    try:
        bases = shipped_bases(folder, case["own"], case["paths"], lambda path: case["text"], case["today"])
        answers.append(sorted(bases))
    except Exception as error:
        answers.append("Python raised " + repr(error))
json.dump(answers, sys.stdout)
`;

function pythonAnswers(folders) {
  const input = JSON.stringify({ folders, own: OWN, paths: PATHS, text: TEXT, today: TODAY });
  const run = spawnSync(python, ["-B", "-c", PYTHON_READER, engine], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

function nodeAnswer(folder) {
  try {
    return [...shippedBases(folder, OWN, PATHS, { read: () => TEXT, version: TODAY }).keys()].sort();
  } catch (error) {
    return `Node threw ${error}`;
  }
}

test("both engines answer alike for develop's record, however it is damaged", { skip: !python && "needs Python 3.8+" },
  (t) => {
    const seed = Number(process.env.DAMAGED_RECORD_SEED ?? Math.floor(Math.random() * 2 ** 32));
    t.diagnostic(`DAMAGED_RECORD_SEED=${seed}`);
    const random = randomFrom(seed);
    const records = [Buffer.from(JSON.stringify(GOOD)), ...Array.from({ length: RECORDS }, () => damaged(random))];
    const root = mkdtempSync(join(tmpdir(), "damaged-records-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeRepo(root, records);
    const folders = records.map((_, at) => join(root, String(at)));
    const ofPython = pythonAnswers(folders);
    assert.deepEqual(ofPython[0], [RULE, HELD].sort(), "the undamaged record names both texts");
    folders.forEach((folder, at) => {
      const replay = `DAMAGED_RECORD_SEED=${seed}, record ${at}: ${JSON.stringify(records[at].toString("latin1"))}`;
      assert.deepEqual(nodeAnswer(folder), ofPython[at], replay);
    });
  });
