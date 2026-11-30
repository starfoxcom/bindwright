// Both review tiers cut a check's output past 4000 bytes with one shared Python line:
// the cut lands on a whole character and the marker follows it at once, so a reviewer
// knows the text is incomplete and a cut line never reads as a whole one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { python } from "./python.js";

const ROOT = new URL("../../", import.meta.url);
// The routine tier cuts each project check and the template list; the deep tier its list.
const COPIES = { ".github/workflows/claude-code-review.yml": 2, ".github/workflows/claude.yml": 1 };
const CUT = /python3 -I -c '(import sys; b = open\(sys\.argv\[1\], "rb"\)[^']*)'/g;
const MARKER = Buffer.from("(cut at 4000 bytes)\n");

const programs = Object.entries(COPIES).flatMap(([workflow, count]) => {
  const found = [...readFileSync(new URL(workflow, ROOT), "utf8").matchAll(CUT)].map((m) => m[1]);
  return found.length === count ? found : [`${workflow} holds ${found.length} cuts, not ${count}`];
});

const dir = mkdtempSync(join(tmpdir(), "output-cut-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function cut(input) {
  const file = join(dir, "out");
  writeFileSync(file, input);
  const r = spawnSync(python, ["-I", "-c", programs[0], file]);
  assert.equal(r.status, 0, String(r.stderr));
  return r.stdout;
}

const utf8 = (s) => Buffer.from(s, "utf8");
const ROWS = [
  ["empty output", Buffer.alloc(0)],
  ["exactly 4000 bytes", Buffer.alloc(4000, "x")],
  ["one byte over", Buffer.alloc(4001, "x")],
  ["a long line after a short header", utf8(`FAIL: check\n${"x".repeat(5000)}`)],
  ["a line break right at the cut", utf8(`${"a".repeat(3979)}\n${"b".repeat(100)}`)],
  ["2-byte characters across the cut", utf8("é".repeat(2500))],
  ["3-byte characters across the cut", utf8(`x${"日".repeat(2000)}`)],
  ["4-byte characters across the cut", utf8(`xx${"😀".repeat(1200)}`)],
  ["a path list cut mid-path", utf8(Array.from({ length: 400 }, (_, i) => `- src/file${i}.py\n`).join(""))],
  ["a megabyte of output", Buffer.alloc(1 << 20, "x")],
];

test("every review workflow holds the same output cut", () => {
  assert.equal(new Set(programs).size, 1, programs.join("\n"));
});

for (const [name, input] of ROWS) {
  test(`the output cut keeps ${name} readable`, { skip: !python && "no Python 3.8+" }, () => {
    const out = cut(input);
    if (input.length <= 4000) return assert.ok(out.equals(input));
    assert.ok(out.length <= 4000, `${out.length} bytes`);
    assert.ok(out.subarray(-MARKER.length).equals(MARKER), "ends in the marker");
    const kept = out.subarray(0, -MARKER.length);
    assert.ok(input.subarray(0, kept.length).equals(kept), "keeps a prefix of the output");
    assert.ok(kept.length >= 3977, `keeps ${kept.length} bytes`);
    new TextDecoder("utf-8", { fatal: true }).decode(kept);
  });
}
