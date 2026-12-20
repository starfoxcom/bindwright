// The changelog page lists every release CHANGELOG.md holds, newest first, read and written by
// tools/page_changelog.mjs; these rows pin how each shape of the file is read and shown.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fillChangelog, inlineHtml, parseChangelog, splitHeadline } from "../../tools/page_changelog.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8").replace(/\r\n/g, "\n");
const page = readFileSync(join(root, "page", "changelog", "index.html"), "utf8").replace(/\r\n/g, "\n");

const SAMPLE = [
  "# Changelog", "", "## [Unreleased]", "", "New entries go in `changelog.d/`.", "",
  "## [v2.1.0] — 2026-12-19", "", "v2.1.0 adds away mode.", "",
  "### Added", "",
  "- **Away mode** (#12). One command when you step away.",
  "  It reaches every session.",
  "- A plain entry with no bold lead.", "",
  "### Fixed", "", "- **A fix.**", "", "---", "",
  "## [v2.0.0] — 2026-12-01 — the big one", "", "First paragraph.", "", "Second paragraph.", "",
  "### Breaking", "", "- **Renamed a command**, with the old name gone. Use the new one.", "",
  "### Migration", "", "Run the update, then:", "", "1. Answer the questions.", "2. Commit the result.", "",
  "---", "", "**Group label**", "", "- Grouped entry.", "  - Nested point.", "", "---", "",
].join("\n");

const PAGE = "<main>\n    <!-- changelog:releases -->\n    <p>old</p>\n    <!-- /changelog:releases -->\n</main>";
const rendered = fillChangelog(PAGE, parseChangelog(SAMPLE));

test("reads each release with its version, date, title and description, newest first", () => {
  const releases = parseChangelog(SAMPLE);
  assert.deepEqual(releases.map(({ version, date, title }) => ({ version, date, title })), [
    { version: "v2.1.0", date: "2026-12-19", title: null },
    { version: "v2.0.0", date: "2026-12-01", title: "the big one" },
  ]);
  assert.deepEqual(releases[1].summary,
    [{ type: "p", text: "First paragraph." }, { type: "p", text: "Second paragraph." }]);
  assert.deepEqual(releases.map((r) => r.sections.map((s) => s.heading)),
    [["Added", "Fixed"], ["Breaking", "Migration"]]);
});

const HEADLINE_ROWS = [
  { name: "a bold lead that ends a sentence is the headline", text: "**A fix.** More here.",
    expected: { headline: "**A fix.**", rest: "More here." } },
  { name: "issue numbers after the lead stay in the headline", text: "**Away mode** (#12). One command.",
    expected: { headline: "**Away mode** (#12).", rest: "One command." } },
  { name: "a lead the sentence goes on from keeps the whole sentence", text: "**Renamed**, with x. Use y.",
    expected: { headline: "**Renamed**, with x.", rest: "Use y." } },
  { name: "a dot inside a version or a code span is no sentence end", text: "Pins v1.2.0 and `a. B` now. Then.",
    expected: { headline: "Pins v1.2.0 and `a. B` now.", rest: "Then." } },
  { name: "a next sentence that opens with code", text: "**Lead** goes on. `cmd` runs now.",
    expected: { headline: "**Lead** goes on.", rest: "`cmd` runs now." } },
  { name: "a next sentence that opens lowercase", text: "It prints. gh refuses a short one.",
    expected: { headline: "It prints.", rest: "gh refuses a short one." } },
  { name: "an abbreviation's dot is no sentence end", text: "Tools, e.g. lizard, run. Then.",
    expected: { headline: "Tools, e.g. lizard, run.", rest: "Then." } },
  { name: "one sentence is all headline", text: "Just one", expected: { headline: "Just one", rest: "" } },
];

for (const row of HEADLINE_ROWS) {
  test(`headline: ${row.name}`, () => assert.deepEqual(splitHeadline(row.text), row.expected));
}

// The pieces of HTML a row expects, in order, with any whitespace between them.
const inOrder = (...pieces) => new RegExp(pieces.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*"));

const RENDER_ROWS = [
  { name: "a release links to its own anchor",
    expected: ['<article class="release" id="v2.1.0">', '<div class="release-head">', '<h3><a href="#v2.1.0">'] },
  { name: "a release shows its date", expected: ['<time datetime="2026-12-19">2026-12-19</time>'] },
  { name: "the rest of an entry folds behind its headline, its lines joined",
    expected: ["<summary><strong>Away mode</strong> (#12).</summary>",
      "<p>One command when you step away. It reaches every session.</p>"] },
  { name: "an entry with no more text is a plain item", expected: ["<li><strong>A fix.</strong></li>"] },
  { name: "a release counts its entries by kind, one and several",
    expected: ['2 <span data-t="changelog.count.added.other">new features</span>,',
      '1 <span data-t="changelog.count.fixed.one">fix</span>'] },
  { name: "a known heading is translated", expected: ['<h4 data-t="changelog.section.added">Added</h4>'] },
  { name: "every description paragraph is kept",
    expected: ["First paragraph.</p>", '<p class="release-summary" lang="en">Second'] },
  { name: "a section that is not one list of entries shows whole",
    expected: ['<h4 lang="en">Migration</h4>', '<div class="section-text" lang="en">',
      "<p>Run the update, then:</p>", "<ol>", "<li>Answer the questions.</li>"] },
  { name: "a rule inside a section is a rule, and a label after it its own paragraph",
    expected: ["</ol>", "<hr>", "<p><strong>Group label</strong></p>", "<ul>"] },
  { name: "a nested list stays inside its item",
    expected: ["<li>", "<p>Grouped entry.</p>", "<ul>", "<li>Nested point.</li>"] },
];

test("a rule that closes a release is not shown, and its last section stays a list of entries", () => {
  assert.equal(rendered.match(/<hr>/g)?.length, 1);
  assert.match(rendered, inOrder('<h4 data-t="changelog.section.fixed">Fixed</h4>', '<ul class="entries"'));
});

for (const row of RENDER_ROWS) {
  test(`render: ${row.name}`, () => {
    assert.match(rendered, inOrder(...row.expected));
    assert.ok(!rendered.includes("<p>old</p>"));
  });
}

test("a page without the changelog:releases markers is refused", () => {
  assert.throws(() => fillChangelog("<main></main>", []), /no changelog:releases markers/);
});

test("the changelog page on disk is the one tools/page_languages.mjs writes", () => {
  assert.equal(page, fillChangelog(page, parseChangelog(changelog)), "run node tools/page_languages.mjs");
});

test("every release in CHANGELOG.md has a date, a description and entries", () => {
  const releases = parseChangelog(changelog);
  assert.equal(releases.length, changelog.split("\n").filter((line) => /^## \[v/.test(line)).length);
  const version = readFileSync(join(root, "VERSION"), "utf8").trim().replace(/^v/, "");
  assert.equal(releases[0].version, `v${version}`);
  for (const release of releases) {
    assert.match(release.date ?? "", /^\d{4}-\d{2}-\d{2}$/, `${release.version} has a date`);
    assert.ok(release.summary.length > 0, `${release.version} has a one-sentence description under its heading`);
    assert.ok(release.sections.some((s) => s.blocks.length > 0), `${release.version} has entries`);
  }
});

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' };
const pageText = (html) => html.replace(/<[^>]+>/g, " ").replace(/&(amp|lt|gt|quot);/g, (e) => ENTITIES[e]);
const words = (text) => text.match(/[A-Za-z0-9]+/g) ?? [];

// Each release's Markdown body by version, and its page body by version.
function markdownBodies() {
  const bodies = new Map();
  for (const part of changelog.split(/^(?=## \[)/m)) {
    const heading = /^## \[(v[\d.]+)\]\s*(?:[—-]\s*[\d-]+)?\s*(?:[—-]\s*(.+))?$/m.exec(part);
    if (heading) bodies.set(heading[1], [heading[2] ?? "", ...part.split("\n").slice(1)].join("\n"));
  }
  return bodies;
}

test("every word of every release reaches the page, in order", () => {
  const article = /<article class="release" id="(v[\d.]+)">[\s\S]*?<div class="release-body">([\s\S]*?)<\/article>/g;
  const pageBodies = new Map([...page.matchAll(article)].map(([, version, body]) => [version, body]));
  for (const [version, markdown] of markdownBodies()) {
    const expected = markdown.replace(/^\s*(?:[-*]|\d+\.)\s+/gm, "").replace(/\]\([^)\s]+\)/g, "]");
    assert.deepEqual(words(pageText(pageBodies.get(version) ?? "")), words(expected), version);
  }
});

test("no Markdown marker shows on the page outside code", () => {
  const text = pageText(page.replace(/<code>[\s\S]*?<\/code>/g, " "));
  assert.deepEqual(text.match(/\*\*|(?:^|\s)[*_](?=[^\s*_])|`/g) ?? [], []);
});

const INLINE_ROWS = [
  { name: "code span is escaped and not read as Markdown",
    input: "run `a <b> **c**`", expected: "run <code>a &lt;b&gt; **c**</code>" },
  { name: "a double-backtick span holds a backtick", input: "``a `b` c`` d", expected: "<code>a `b` c</code> d" },
  { name: "bold", input: "a **b** c", expected: "a <strong>b</strong> c" },
  { name: "bold around a code span", input: "**a `b` c**", expected: "<strong>a <code>b</code> c</strong>" },
  { name: "two bold runs around code on one line", input: "**`a` b** x **`c` d**",
    expected: "<strong><code>a</code> b</strong> x <strong><code>c</code> d</strong>" },
  { name: "asterisk emphasis", input: "an *after* word", expected: "an <em>after</em> word" },
  { name: "underscore emphasis, not inside a word", input: "_(note)_ and snake_case_name",
    expected: "<em>(note)</em> and snake_case_name" },
  { name: "https link",
    input: "[docs](https://example.com/x)", expected: '<a href="https://example.com/x">docs</a>' },
  { name: "anchor link", input: "[see](#v1)", expected: '<a href="#v1">see</a>' },
  { name: "other scheme keeps only the label", input: "[x](javascript:void)", expected: "x" },
  { name: "html in text is escaped", input: "<script>", expected: "&lt;script&gt;" },
];

for (const row of INLINE_ROWS) {
  test(`inline: ${row.name}`, () => assert.equal(inlineHtml(row.input), row.expected));
}
