// The update's line merge beside a project's kept sections and reworded list items: a section right next to a
// line the templates changed, or an item added next to a reworded one, settles by itself, anything less clear
// stays a clash, and the Python twin agrees.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { settleKeptClashes } from "../keep.js";
import { gitMerge, MERGE_LABELS } from "../update.js";
import { python } from "./python.js";
import { RULE, needsPython, update } from "./update-run.js";

const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
const KEPT = "<!-- bindwright:keep -->\nmine\n<!-- bindwright:end-keep -->\n";
const ALSO = KEPT.replace("mine", "mine too");
const crlf = (text) => text.replaceAll("\n", "\r\n");
// A clash two lines below the opening line of a front matter, between a release's keys and a kept one.
const front = (open, close) => {
  const text = (first, last, keys) => `${first}\nname: x\nuse: y\n${keys}a: 1\n${last}\nbody\n`;
  return [text("---", "---", "b: 1\n"), text(open, close, `b: 1\n${KEPT}`), text("---", "---", "b: 2\nmine\n"), 1];
};
// A changed line with a kept section above it, inside a longer text and with every line indented alike.
const within = (above, below = "", indent = "") => {
  const base = `${above}${indent}a\n${indent}b\n${indent}c\n${below}`;
  const put = (lines) => base.replace(`${indent}b\n`, lines);
  return [base, put(`${KEPT}${indent}b\n`), put(`${indent}mine\n${indent}B\n`), 1];
};
const merge = (...texts) => settleKeptClashes(gitMerge(...texts), MERGE_LABELS, texts);

// Each row: the last update's text, the repo's, the templates', and the settled text.
const SETTLED = {
  "above the changed line": ["a\nb\nc\n", `a\n${KEPT}b\nc\n`, "a\nB\nc\n", `a\n${KEPT}B\nc\n`],
  "below the changed line": ["a\nb\nc\n", `a\nb\n${KEPT}c\n`, "a\nB\nc\n", `a\nB\n${KEPT}c\n`],
  "on both sides": ["a\nb\nc\n", `a\n${KEPT}b\n${ALSO}c\n`, "a\nB\nc\n", `a\n${KEPT}B\n${ALSO}c\n`],
  "a blank line between them": ["a\nb\nc\n", `a\n${KEPT}\nb\nc\n`, "a\nB\nc\n", `a\n${KEPT}\nB\nc\n`],
  "the templates dropped the line": ["a\nb\nc\n", `a\n${KEPT}b\nc\n`, "a\nc\n", `a\n${KEPT}c\n`],
  "one line became two": ["a\nb\nc\n", `a\n${KEPT}b\nc\n`, "a\nB\nB2\nc\n", `a\n${KEPT}B\nB2\nc\n`],
  "Windows line endings": [crlf("a\nb\nc\n"), crlf(`a\n${KEPT}b\nc\n`), crlf("a\nB\nc\n"), crlf(`a\n${KEPT}B\nc\n`)],
  "a line below the front matter": ["---\na: 1\n---\nb\nc\nd\n", `---\na: 1\n---\nb\n${KEPT}c\nd\n`,
    "---\na: 1\n---\nb\nC\nd\n", `---\na: 1\n---\nb\n${KEPT}C\nd\n`],
  "a line below a code block": ["~~~~\n~~~\n~~~~\na\nb\nc\n", `~~~~\n~~~\n~~~~\na\n${KEPT}b\nc\n`,
    "~~~~\n~~~\n~~~~\na\nB\nc\n", `~~~~\n~~~\n~~~~\na\n${KEPT}B\nc\n`],
  "a line below a closed comment and code that shows a tag": ["<!-- x -->\n```\n<div>\n```\na\nb\nc\n",
    `<!-- x -->\n\`\`\`\n<div>\n\`\`\`\na\n${KEPT}b\nc\n`, "<!-- x -->\n```\n<div>\n```\na\nB\nc\n",
    `<!-- x -->\n\`\`\`\n<div>\n\`\`\`\na\n${KEPT}B\nc\n`],
  "an item the templates added below a reworded one": ["- a\n- b\n- c\n", "- a\n- mine\n- c\n",
    "- a\n- b\n- new\n- c\n", "- a\n- mine\n- new\n- c\n"],
  "an item the templates added above a reworded one": ["- a\n- b\n- c\n", "- a\n- mine\n- c\n",
    "- a\n- new\n- b\n- c\n", "- a\n- new\n- mine\n- c\n"],
  "an item the templates added between two reworded ones": ["- a\n- b\n- c\n", "- a2\n- b2\n- c\n",
    "- a\n- new\n- b\n- c\n", "- a2\n- new\n- b2\n- c\n"],
  "an item the project added below one the templates reworded": ["- a\n- b\n- c\n", "- a\n- b\n- mine\n- c\n",
    "- a\n- B\n- c\n", "- a\n- B\n- mine\n- c\n"],
  "an item added below a reworded one at the end of its list": ["- a\n- b\n\nc\n", "- a\n- mine\n\nc\n",
    "- a\n- b\n- new\n\nc\n", "- a\n- mine\n- new\n\nc\n"],
  "no final newline": ["a\nb\n", `a\n${KEPT}b`, "a\nB\n", `a\n${KEPT}B`],
};

// Each row: the last update's text, the repo's, the templates', and the clashes left.
const CLASHING = {
  "the project changed the line too": ["a\nb\nc\n", `a\n${KEPT}ours\nc\n`, "a\nB\nc\n", 1],
  "the project's line has no markers": ["a\nb\nc\n", "a\nmine\nb\nc\n", "a\nB\nc\n", 1],
  "a line without markers beside the section": ["a\nb\nc\n", `a\nplain\n${KEPT}b\nc\n`, "a\nB\nc\n", 1],
  "the section holds the changed line": ["a\nb\nc\n", `a\n${KEPT.replace("mine", "b")}c\n`, "a\nB\nc\n", 1],
  "both added lines in the same place": ["a\nc\n", `a\n${KEPT}c\n`, "a\nnew\nc\n", 1],
  "the section sits between two changed lines": ["a\nb\nc\nd\n", `a\nb\n${KEPT}c\nd\n`, "a\nB\nC\nd\n", 1],
  "both sides reworded the same item": ["- a\n- b\n- c\n", "- a\n- mine\n- c\n", "- a\n- B\n- new\n- c\n", 1],
  "both sides added an item in the same place": ["- a\n- b\n", "- a\n- mine\n- b\n", "- a\n- new\n- b\n", 1],
  "the project dropped an item the templates added to": ["- a\n- b\n- c\n", "- a\n- c\n", "- a\n- b\n- new\n- c\n", 1],
  "a numbered item added below a reworded one": ["1. a\n2. b\n", "1. a\n2. mine\n", "1. a\n2. b\n3. new\n", 1],
  "an item that runs on below its first line": ["- a\n- b\n  more\n- c\n", "- a\n- mine\n  too\n- c\n",
    "- a\n- b\n  more\n- new\n- c\n", 1],
  "an item added above one whose second line stays": ["- a\n- b\n  more\n- c\n", "- a\n- mine\n  more\n- c\n",
    "- a\n- new\n- b\n  more\n- c\n", 1],
  "an item added above one that goes on after a blank line": ["- a\n- b\n\n  more\n- c\n",
    "- a\n- mine\n\n  more\n- c\n", "- a\n- new\n- b\n\n  more\n- c\n", 1],
  "the item the templates added is the project's wording": ["- a\n- b\n- c\n", "- a\n- new\n- c\n",
    "- a\n- b\n- new\n- c\n", 1],
  "the item the project added is the templates' wording": ["- a\n- b\n- c\n", "- a\n- b\n- x\n- c\n",
    "- a\n- x\n- c\n", 1],
  "the item the project added stands elsewhere in the templates": ["1. a\n- b\n- c\n", "1. a\n- b\n- x\n- c\n",
    "- x\n1. a\n- B\n- c\n", 1],
  "the project's new wording stands elsewhere in the templates": ["- a\n- b\n- c\n", "- x\n- a\n- b\n- mine\n- c\n",
    "- a\n- x\n- c\n", 1],
  "the templates' new wording stands elsewhere in the project": ["- a\n- b\n- c\n", "- a\n- x\n- c\n",
    "- x\n- a\n- b\n- new\n- c\n", 1],
  "an item added above one whose rest is in the next clash": ["- a\n- b\n\n  more\n- c\n",
    "- a\n- mine\n\n  mine more\n- c\n", "- a\n- b\n- new\n\n  new more\n- c\n", 2],
  "a nested item added below a reworded one": ["- a\n  - b\n- c\n", "- a\n  - mine\n- c\n",
    "- a\n  - b\n  - new\n- c\n", 1],
  "a line of bullets that draws a rule": ["a\n\n- - -\n- c\n", "a\n\n- mine\n- c\n", "a\n\n- - -\n- new\n- c\n", 1],
  "an item in fenced code": ["```\n- b\n```\n", "```\n- mine\n```\n", "```\n- b\n- new\n```\n", 1],
  "an old line that reads as a marker": ["a\nTitle\n=======\nc\n", `a\n${KEPT}Title\nc\n`, "a\nNew\nc\n", 1],
  "a table row the section may set too": ["|a|\n|b|\n|c|\n", `|a|\n${KEPT}|b|\n|c|\n`, "|a|\n|mine|\n|B|\n|c|\n", 1],
  "a key of the front matter": ["---\na: 1\nb: 1\n---\n", `---\na: 1\n${KEPT}b: 1\n---\n`, "---\na: 1\nb: 2\n---\n", 1],
  "a key further down the front matter": front("---", "---"),
  "front matter after a byte-order mark": front("\uFEFF---", "---"),
  "front matter opened with a space after it": front("--- ", "---"),
  "front matter closed with a space after it": front("---", "--- "),
  "front matter closed by dots": front("---", "..."),
  "front matter after a blank line": front("\n---", "---"),
  "front matter after a byte-order mark and a blank line": front("\uFEFF\n---", "---"),
  "a line of fenced code": within("```sh\n", "```\n"),
  "a line of code fenced with tildes": within("~~~\n", "~~~\n"),
  "a line of a code block that shows another": within("````md\n```sh\nx\n```\n", "````\n"),
  "a line of a code block in a list": within("- ```sh\n", "  ```\n", "  "),
  "a line of a block after one an indented fence closed": within("```\nx\n  ```\n```\n", "```\n"),
  "a line of indented code": within("x\n\n", "", "    "),
  "a line of indented code in a quote": within("", "", ">     "),
  "a line of indented code behind a list marker": within("", "", "-     "),
  "a line of code in HTML": within("<pre>\n", "</pre>\n"),
  "a line of an HTML code element": within("<code>\n", "</code>\n"),
  "a line of code below a comment that shows a fence": within("<!--\n```\n-->\n```\n", "```\n"),
  "a line of code below a fence inside an HTML block": within("<div>\n```\n</div>\n\n```\n", "```\n"),
  "a line of code below a fence inside a processing instruction": within("<?x\n\n```\n?>\n```\n", "```\n"),
  "a line of code after a byte-order mark": within("\uFEFF```sh\n", "```\n"),
  "a line of code whose fence follows a lone carriage return": within("x\r```sh\n", "```\n"),
  "a clash that opens a code block": ["a\nb\nc\n", `a\n${KEPT}b\nc\n`, "a\n```\nB\n```\nc\n", 1],
  "a row of a table with no outer bars": ["a|1\nb|1\nc|1\n", `a|1\n${KEPT}b|1\nc|1\n`, "a|1\nb|2\nc|1\n", 1],
  "a second clash with no section": ["a\nb\nc\nd\ne\nf\n", `a\n${KEPT}b\nc\nd\nours\nf\n`, "a\nB\nc\nd\nE\nf\n", 1],
};

test("a kept section beside a line the templates changed settles by itself", () => {
  for (const [name, [base, ours, theirs, text]] of Object.entries(SETTLED)) {
    assert.deepEqual(merge(ours, base, theirs), { text, conflicts: 0 }, name);
  }
});

test("a clash that is not only a kept section beside a change stays a clash", () => {
  for (const [name, [base, ours, theirs, conflicts]] of Object.entries(CLASHING)) {
    const merged = merge(ours, base, theirs);
    assert.equal(merged.conflicts, conflicts, name);
    assert.equal(merged.text.split("<<<<<<< ").length - 1, conflicts, name);
  }
});

test("an update merges a rule whose kept section sits beside the changed line", needsPython, async () => {
  let settled;
  const { out, repo } = await update((r) => {
    const today = r.read(RULE);
    const [title] = today.split("\n");
    const base = today.replace(title, "# An older title");
    settled = today.replace(title, () => `${title}\n${KEPT.trimEnd()}`);
    r.pristine.files[RULE] = base;
    r.write(RULE, settled.replace(title, "# An older title"));
  });
  assert.deepEqual(out.merged, [RULE]);
  assert.equal(repo.read(RULE), settled);
});

const PY = `
import json, sys
sys.path.insert(0, sys.argv[1])
from keep import settle_kept_clashes
from update import MERGE_LABELS, git_merge
jobs = json.loads(sys.stdin.buffer.read().decode("utf-8"))
merged = [settle_kept_clashes(git_merge(*job), MERGE_LABELS, job) for job in jobs]
sys.stdout.write(json.dumps([dict(zip(("text", "conflicts"), result)) for result in merged]))
`;

test("the Python twin settles and keeps the same clashes", { skip: !python && "needs Python 3.8+" }, () => {
  const rows = Object.entries({ ...SETTLED, ...CLASHING });
  const jobs = rows.map(([, [base, ours, theirs]]) => [ours, base, theirs]);
  const run = spawnSync(python, ["-c", PY, engine], { input: JSON.stringify(jobs), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const got = JSON.parse(run.stdout);
  rows.forEach(([name], i) => assert.deepEqual(got[i], merge(...jobs[i]), name));
});
