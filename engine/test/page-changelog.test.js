// The changelog page lists every release CHANGELOG.md holds, newest first, read by
// tools/page_changelog.mjs; these rows pin how each shape of the file is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { inlineHtml, parseChangelog } from "../../tools/page_changelog.mjs";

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
    assert.ok(release.sections.some((s) => s.entries.length > 0), `${release.version} has entries`);
  }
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
