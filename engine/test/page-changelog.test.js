// The changelog page lists every release CHANGELOG.md holds, newest first, read by
// tools/page_changelog.mjs; these rows pin how each shape of the file is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fillChangelog, inlineHtml, parseChangelog } from "../../tools/page_changelog.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SAMPLE = [
  "# Changelog",
  "",
  "## [Unreleased]",
  "",
  "New entries go in `changelog.d/`.",
  "",
  "## [v2.1.0] — 2026-12-19",
  "",
  "v2.1.0 adds away mode.",
  "",
  "### Added",
  "",
  "- **Away mode** (#12). One command when you step away.",
  "  It reaches every session.",
  "- A plain entry with no bold lead.",
  "",
  "### Fixed",
  "",
  "- **A fix.**",
  "",
  "## [v2.0.0] — 2026-12-01 — the big one",
  "",
  "### Breaking",
  "",
  "- **Renamed a command.** Old name gone.",
  "",
].join("\n");

test("reads each release with its version, date, title and summary, newest first", () => {
  const releases = parseChangelog(SAMPLE);
  assert.deepEqual(
    releases.map(({ version, date, title, summary }) => ({ version, date, title, summary })),
    [
      { version: "v2.1.0", date: "2026-12-19", title: null, summary: "v2.1.0 adds away mode." },
      { version: "v2.0.0", date: "2026-12-01", title: "the big one", summary: "" },
    ],
  );
});

const ENTRY_ROWS = [
  { name: "bold lead splits off the headline", release: 0, section: 0, entry: 0,
    expected: { headline: "Away mode", text: "(#12). One command when you step away.\nIt reaches every session." } },
  { name: "an entry without a bold lead keeps its first line as the headline", release: 0, section: 0, entry: 1,
    expected: { headline: "A plain entry with no bold lead.", text: "" } },
  { name: "a bold lead alone leaves no text", release: 0, section: 1, entry: 0,
    expected: { headline: "A fix.", text: "" } },
];

for (const row of ENTRY_ROWS) {
  test(`entry: ${row.name}`, () => {
    const releases = parseChangelog(SAMPLE);
    assert.deepEqual(releases[row.release].sections[row.section].entries[row.entry], row.expected);
  });
}

test("keeps each release's section headings in file order", () => {
  const releases = parseChangelog(SAMPLE);
  assert.deepEqual(releases.map((r) => r.sections.map((s) => s.heading)), [["Added", "Fixed"], ["Breaking"]]);
});

test("reads every release the real CHANGELOG.md holds", () => {
  const markdown = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const releases = parseChangelog(markdown);
  const headings = markdown.split(/\r?\n/).filter((line) => /^## \[v/.test(line));
  assert.equal(releases.length, headings.length);
  const version = readFileSync(join(root, "VERSION"), "utf8").trim();
  assert.equal(releases[0].version, `v${version.replace(/^v/, "")}`);
  for (const release of releases) {
    assert.match(release.date ?? "", /^\d{4}-\d{2}-\d{2}$/, `${release.version} has a date`);
    assert.ok(release.summary, `${release.version} has a one-sentence description under its heading`);
    assert.ok(release.sections.some((s) => s.entries.length > 0), `${release.version} has entries`);
  }
});

test("the changelog page on disk is the one tools/page_languages.mjs writes", () => {
  const html = readFileSync(join(root, "page", "changelog", "index.html"), "utf8").replace(/\r\n/g, "\n");
  const releases = parseChangelog(readFileSync(join(root, "CHANGELOG.md"), "utf8"));
  assert.equal(html, fillChangelog(html, releases), "run node tools/page_languages.mjs");
});

const SHAPES = [
  "## [v1.0.0] — 2026-11-01",
  "",
  "### Migration",
  "",
  "- **Run the update.** Then:",
  "  1. Answer the questions.",
  "  2. Commit the result.",
].join("\n");

const PAGE = "<main>\n    <!-- changelog:releases -->\n    <p>old</p>\n    <!-- /changelog:releases -->\n</main>";

const RENDER_ROWS = [
  { name: "a release links to its own anchor", markdown: SAMPLE,
    expected: '<article class="release" id="v2.1.0">\n      <div class="release-head">\n'
      + '        <h3><a href="#v2.1.0">v2.1.0</a></h3>' },
  { name: "a release shows its date", markdown: SAMPLE, expected: '<time datetime="2026-12-19">2026-12-19</time>' },
  { name: "the issue numbers the text opens with join the headline, the rest folds behind it",
    markdown: SAMPLE, expected: "<summary>Away mode (#12)</summary>\n"
      + "            <p>One command when you step away. It reaches every session.</p>" },
  { name: "an entry with no text is a plain item", markdown: SAMPLE, expected: "<li>A fix.</li>" },
  { name: "a release counts its entries by kind, one and several", markdown: SAMPLE,
    expected: '<p class="release-counts">2 <span data-t="changelog.count.added.other">new features</span>, '
      + '1 <span data-t="changelog.count.fixed.one">fix</span></p>' },
  { name: "a release with no counted section has no count line", markdown: SHAPES.replace("Migration", "Notes"),
    absent: "release-counts" },
  { name: "a known section heading is translated", markdown: SAMPLE,
    expected: '<h4 data-t="changelog.section.added">Added</h4>' },
  { name: "any other heading stays in English", markdown: SHAPES, expected: '<h4 lang="en">Migration</h4>' },
  { name: "numbered lines become a numbered list", markdown: SHAPES,
    expected: "<ol>\n              <li>Answer the questions.</li>\n"
      + "              <li>Commit the result.</li>\n            </ol>" },
];

for (const row of RENDER_ROWS) {
  test(`render: ${row.name}`, () => {
    const html = fillChangelog(PAGE, parseChangelog(row.markdown));
    if (row.expected) assert.ok(html.includes(row.expected), html);
    if (row.absent) assert.ok(!html.includes(row.absent), html);
    assert.ok(!html.includes("<p>old</p>"));
  });
}

test("a page without the changelog:releases markers is refused", () => {
  assert.throws(() => fillChangelog("<main></main>", []), /no changelog:releases markers/);
});

const INLINE_ROWS = [
  { name: "code span is escaped and not read as Markdown",
    input: "run `a <b> **c**`", expected: "run <code>a &lt;b&gt; **c**</code>" },
  { name: "bold", input: "a **b** c", expected: "a <strong>b</strong> c" },
  { name: "https link",
    input: "[docs](https://example.com/x)", expected: '<a href="https://example.com/x">docs</a>' },
  { name: "anchor link", input: "[see](#v1)", expected: '<a href="#v1">see</a>' },
  { name: "other scheme keeps only the label", input: "[x](javascript:void)", expected: "x" },
  { name: "html in text is escaped", input: "<script>", expected: "&lt;script&gt;" },
];

for (const row of INLINE_ROWS) {
  test(`inline: ${row.name}`, () => {
    assert.equal(inlineHtml(row.input), row.expected);
  });
}
