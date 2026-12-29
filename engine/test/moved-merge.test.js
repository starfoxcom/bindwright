// The update's line merge where the project moved a section of a Markdown file: the templates' change goes where
// the section now stands, anything less clear stays a clash, and the Python twin agrees.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { settleMovedClashes } from "../moved.js";
import { gitMerge, MERGE_LABELS } from "../update.js";
import { python } from "./python.js";
import { needsPython, update } from "./update-run.js";

const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
const crlf = (text) => text.replaceAll("\n", "\r\n");
const doc = (...sections) => `${["# Title", ...sections].join("\n\n")}\n`;
const kept = (text) => `<!-- bindwright:keep -->\n${text}\n<!-- bindwright:end-keep -->`;
const A = "## A\n\na text";
// Longer than C, so git keeps B in place and reads C as the section that moved.
const B = `## B\n\n${["one", "two", "three", "four", "five", "six"].map((n) => `b ${n}`).join("\n\n")}`;
const C = "## C\n\nc one\n\nc two\n\nc three";
const D = "## D\n\nd text";
const NEW = C.replace("c two", "c new\n\nc more");
const OWN = kept("## Mine\n\nmy text");
const BASE = doc(A, B, C);
const THEIRS = doc(A, B, NEW);

// Each row: the last update's text, the repo's, the templates', and the settled text.
const SETTLED = {
  "a section moved up": [BASE, doc(A, C, B), THEIRS, doc(A, NEW, B)],
  "Windows line endings": [crlf(BASE), crlf(doc(A, C, B)), crlf(THEIRS), crlf(doc(A, NEW, B))],
  "a section moved to the end of a file without a final newline": [doc(C, A, B), doc(A, B, C).trimEnd(),
    doc(NEW, A, B), doc(A, B, NEW).trimEnd()],
};

const CODE = (...lines) => `## Code\n\n\`\`\`\n${lines.join("\n\n")}\n\`\`\``;
const FRONT = (...lines) => `---\n${lines.join("\n")}\n---\n\n${BASE}`;
const KEYS = "# keys\na: 1\nb: 1\nc: 1\nd: 1\ne: 1";
const LONG = B.replace("## B", "# long");
const TIMES = (wait) => `## A\n\n${wait}`;
// Each row: the last update's text, the repo's and the templates', whose clash stays as git wrote it.
const CLASHING = {
  "a moved section the project edited too": [BASE, doc(A, C.replace("c two", "c mine"), B), THEIRS],
  "a moved section that stands twice": [BASE, doc(A, C, C, B), THEIRS],
  "a moved section with the project's own text at its old place": [BASE, doc(A, C, B, OWN), THEIRS],
  "a line of the project's own at the moved section's old place": [BASE, doc(A, C, B, "my note"), THEIRS],
  "a moved section the project added to": [BASE, doc(A, `${C}\n\nmine`, B), THEIRS],
  "text moved with the rule above it": [doc(A, B, "---\n\ntail"), doc("---\n\ntail", A, B),
    doc(A, B, "---\n\ntail\n\nmore")],
  "a section moved without its subsection": [doc(A, B, C, "### Sub\n\ns text"), doc(A, C, B, "### Sub\n\ns text"),
    doc(A, B, NEW, "### Sub\n\ns text")],
  "a renamed underlined heading in the moved section": [doc(A, B, `${C}\n\nSub\n---\n\ns text`),
    doc(A, `${C}\n\nSub\n---\n\ns text`, B), doc(A, B, `${C}\n\nSetup\n---\n\ns text`)],
  "keys moved within the front matter": [FRONT("# x\nx: 1", KEYS, "# y\ny: 1", "# z"),
    FRONT("# x\nx: 1", "# y\ny: 1", KEYS, "# z"), FRONT("# x\nx: 1", KEYS, "# y\ny: 2", "# z")],
  "commands moved within a code block": [doc(A, CODE("# x\n\nrun x", LONG, "# y\n\nrun y", "# z")),
    doc(A, CODE("# x\n\nrun x", "# y\n\nrun y", LONG, "# z")),
    doc(A, CODE("# x\n\nrun x", LONG, "# y\n\nrun new", "# z"))],
  "a moved section inside a kept one": [BASE, doc(A, kept(C), B), THEIRS],
  "a section moved under a renamed heading": [BASE, doc(A, C.replace("## C", "## Other"), B), THEIRS],
  "an edited line whose old text the project uses in another section": [doc(TIMES("wait 30"), B),
    doc(TIMES("wait 45"), B, "## D\n\nwait 30"), doc(TIMES("wait 60"), B)],
  "a line moved within its section": [doc("## A\n\none\n\ntwo\n\nthree"),
    doc("## A\n\nmine\n\ntwo\n\nthree\n\none"), doc("## A\n\nnew\n\ntwo\n\nthree")],
  "a new section after the moved one": [BASE, doc(A, C, B), doc(A, B, NEW, "## D\n\nd text")],
  "a new section before the moved one": [BASE, doc(A, C, B), doc(A, B, "## D\n\nd text", NEW)],
  "a line added to the section above the moved one": [BASE, doc(A, C, B), doc(A, `${B}\n\nb seven`, NEW)],
  "an underlined heading after the moved section": [BASE, doc(A, C, B), doc(A, B, NEW, "D\n---\n\nd text")],
  "a paragraph moved without its heading": [doc(`${B}\n\ntail`), doc("## B\n\ntail", B.replace("## B", "## D")),
    doc(`${B}\n\nb seven\n\ntail`)],
  "the start of a section moved without its rest": [doc(A, B, `${C}\n\nc four`),
    doc(A, C, B, "c four"), doc(A, B, `${C}\n\nc more\n\nc four`)],
  "a paragraph the templates add at the end of a section moved with a blank line left behind": [doc(A, B, C, D),
    doc(A, C, B, `\n${D}`), doc(A, B, `${C.replace("c one", "c new")}\n\nc four`, D)],
  "a subsection the templates add at the end of a section moved with a blank line left behind": [doc(A, B, C, D),
    doc(A, C, B, `\n${D}`), doc(A, B, C.replace("c one", "c new"), "### New\n\nn text", D)],
  "a moved section that takes in the next one's text in the templates": [doc(A, B, C, D),
    doc(A, C, B, `\n${D}`), doc(A, B, C.replace("c one", "c new"), "d text")],
  "a moved section in a file with an unclosed keep marker": [BASE, doc(A, "<!-- bindwright:keep -->", C, B), THEIRS],
  "a line that reads as a marker": [doc(A, B, C), doc(A, C, B, "Title\n======="), THEIRS],
};

const settle = (texts) => settleMovedClashes(gitMerge(...texts), MERGE_LABELS, texts);
const inMergeOrder = ([base, ours, theirs]) => [ours, base, theirs];

for (const [name, row] of Object.entries(SETTLED)) {
  test(`settles ${name}`, () => {
    const texts = inMergeOrder(row);
    assert.ok(gitMerge(...texts).conflicts > 0, "git alone reports a clash");
    assert.deepEqual(settle(texts), { text: row[3], conflicts: 0 });
  });
}

for (const [name, row] of Object.entries(CLASHING)) {
  test(`leaves a clash for ${name}`, () => {
    const texts = inMergeOrder(row);
    const merged = gitMerge(...texts);
    assert.ok(merged.conflicts > 0, "git alone reports a clash");
    assert.deepEqual(settle(texts), merged);
  });
}

// A rule of several sections, so its last one can move.
const RULE = ".claude/rules/token-efficiency.md";

test("an update puts a changed line in the section the project moved", needsPython, async () => {
  let settled;
  const { out, repo } = await update((r) => {
    const today = r.read(RULE).trimEnd();
    const at = today.lastIndexOf("\n## ");
    const first = today.indexOf("\n## ");
    const moved = (text) => `${text.slice(0, first)}${text.slice(at)}\n${text.slice(first, at).trimEnd()}\n`;
    const older = `${today.slice(0, today.lastIndexOf("\n"))}\nAn older last line.\n`;
    r.pristine.files[RULE] = older;
    settled = moved(today);
    r.write(RULE, moved(older.trimEnd()));
  });
  assert.deepEqual(out.conflict, []);
  assert.deepEqual(out.merged, [RULE]);
  assert.equal(repo.read(RULE), settled);
});

const PY = `
import json, sys
sys.path.insert(0, sys.argv[1])
from moved import settle_moved_clashes
from update import MERGE_LABELS, git_merge
jobs = json.loads(sys.stdin.buffer.read().decode("utf-8"))
merged = [settle_moved_clashes(git_merge(*job), MERGE_LABELS, job) for job in jobs]
sys.stdout.write(json.dumps([dict(zip(("text", "conflicts"), result)) for result in merged]))
`;

test("the Python twin settles and keeps the same clashes", { skip: !python && "needs Python 3.8+" }, () => {
  const rows = Object.entries({ ...SETTLED, ...CLASHING });
  const jobs = rows.map(([, row]) => inMergeOrder(row));
  const run = spawnSync(python, ["-c", PY, engine], { input: JSON.stringify(jobs), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const got = JSON.parse(run.stdout);
  rows.forEach(([name], i) => assert.deepEqual(got[i], settle(jobs[i]), name));
});
