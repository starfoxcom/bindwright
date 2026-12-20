// Reads CHANGELOG.md into the releases the changelog page lists, newest first, and writes them
// into the page between its changelog:releases markers:
//   { version, date, title, summary, sections: [{ heading, blocks }] }
// `summary` and each section's `blocks` keep the Markdown's own structure: paragraphs, lists
// (nested, bulleted or numbered) and rules. A section that is one bulleted list is a list of
// entries, each shown as its headline with the rest folded behind it; any other section shows whole.

import english from "../page/i18n/en.js";

const RELEASE = /^## \[(v[\d.]+)\]\s*(?:[—-]\s*(\d{4}-\d{2}-\d{2}))?\s*(?:[—-]\s*(.+))?$/;
const SECTION = /^### (.+)$/;
const LIST_ITEM = /^( *)([-*]|\d+\.) +(.*)$/;
const RULE = /^ {0,3}(?:-{3,}|\*{3,})\s*$/;

const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === "";

// The lines of one list item after its first: indented lines, a line glued to the one above it,
// and blank lines that the item's own indented text follows. Returns them and where the item ends.
function itemLines(lines, start, indent, contentIndent) {
  const body = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      let next = i;
      while (next < lines.length && isBlank(lines[next])) next++;
      if (next === lines.length || indentOf(lines[next]) <= indent) break;
      body.push(...lines.slice(i, next).map(() => ""));
      i = next;
      continue;
    }
    if (indentOf(line) <= indent && (LIST_ITEM.test(line) || RULE.test(line) || isBlank(lines[i - 1]))) break;
    body.push(line.slice(Math.min(indentOf(line), contentIndent)));
    i++;
  }
  return { body, end: i };
}

// One list from lines[start] on: items at the first item's indent and of its kind.
function readList(lines, start) {
  const [, indent, marker] = LIST_ITEM.exec(lines[start]);
  const ordered = /\d/.test(marker);
  const items = [];
  let i = start;
  for (let match = LIST_ITEM.exec(lines[i] ?? ""); match; match = LIST_ITEM.exec(lines[i] ?? "")) {
    if (match[1].length !== indent.length || /\d/.test(match[2]) !== ordered) break;
    const { body, end } = itemLines(lines, i + 1, indent.length, match[1].length + match[2].length + 1);
    items.push(parseBlocks([match[3], ...body]));
    i = end;
    while (i < lines.length && isBlank(lines[i]) && LIST_ITEM.test(lines[i + 1] ?? "")) i++;
  }
  return { block: { type: "list", ordered, items }, end: i };
}

// Markdown lines as blocks: { type: "p", text }, { type: "rule" } and { type: "list", ordered, items },
// each item itself a list of blocks. Nothing that is not blank is left out.
export function parseBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (isBlank(lines[i])) {
      i++;
    } else if (RULE.test(lines[i])) {
      blocks.push({ type: "rule" });
      i++;
    } else if (LIST_ITEM.test(lines[i])) {
      const { block, end } = readList(lines, i);
      blocks.push(block);
      i = end;
    } else {
      const text = [];
      while (i < lines.length && !isBlank(lines[i]) && !RULE.test(lines[i]) && !LIST_ITEM.test(lines[i])) {
        text.push(lines[i].trim());
        i++;
      }
      blocks.push({ type: "p", text: text.join(" ") });
    }
  }
  return blocks;
}

function fillRelease(release, allLines) {
  // A rule that closes a release separates it from the next one; it is no part of its last section.
  let last = allLines.length;
  while (last > 0 && (isBlank(allLines[last - 1]) || RULE.test(allLines[last - 1]))) last--;
  const lines = allLines.slice(0, last);
  const firstSection = lines.findIndex((line) => SECTION.test(line));
  const intro = firstSection < 0 ? lines : lines.slice(0, firstSection);
  release.summary = parseBlocks(intro);
  if (firstSection < 0) return release;
  let section = null;
  for (const line of lines.slice(firstSection)) {
    const heading = SECTION.exec(line);
    if (heading) {
      section = { heading: heading[1].trim(), lines: [] };
      release.sections.push(section);
    } else {
      section.lines.push(line);
    }
  }
  release.sections = release.sections.map(({ heading, lines: body }) => ({ heading, blocks: parseBlocks(body) }));
  return release;
}

export function parseChangelog(markdown) {
  const releases = [];
  let current = null;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("## ")) {
      const match = RELEASE.exec(line.trim());
      current = match ? { release: newRelease(match), lines: [] } : null;
      if (current) releases.push(current);
      continue;
    }
    current?.lines.push(line);
  }
  return releases.map(({ release, lines }) => fillRelease(release, lines));
}

function newRelease([, version, date = null, title = null]) {
  return { version, date, title, summary: [], sections: [] };
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeHtml = (text) => text.replace(/[&<>"]/g, (ch) => ESCAPES[ch]);
const SAFE_URL = /^(https?:\/\/|#)/;
// A code span opens with a run of backticks and closes with a run of the same length, so
// ``a `b` c`` holds backticks; one space just inside each end is padding, not code.
const CODE_SPAN = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
const codeText = (code) => (/^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code);

// One line of changelog Markdown as HTML: code spans, bold, emphasis, links to http(s) or an anchor.
// Code spans stand aside as numbered marks while the rest is read, so bold may wrap one and
// nothing inside one is read as Markdown.
export function inlineHtml(markdown) {
  const spans = [];
  const marked = markdown.replace(CODE_SPAN, (match, ticks, code) => `\u0000${spans.push(codeText(code)) - 1}\u0000`);
  return escapeHtml(marked)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) =>
      SAFE_URL.test(url) ? `<a href="${url}">${label}</a>` : label)
    .replace(/\u0000(\d+)\u0000/g, (match, index) => `<code>${escapeHtml(spans[Number(index)])}</code>`);
}

// A dot after one of these words does not end the sentence.
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|cf)$/i;

// Where an entry's headline ends: after a bold lead that ends a sentence itself, otherwise at the
// first `.`, `!` or `?` after the lead that whitespace follows, whatever opens the next sentence.
// A code span's text is blanked first and its backticks kept, so a dot inside one never counts.
export function splitHeadline(text) {
  const masked = text.replace(CODE_SPAN, (match, ticks, code) => ticks + "x".repeat(code.length) + ticks);
  const lead = /^\*\*(.+?)\*\*/.exec(masked);
  if (lead && /[.!?]$/.test(lead[1])) {
    return { headline: text.slice(0, lead[0].length), rest: text.slice(lead[0].length).trim() };
  }
  const end = /[.!?](?=\s|$)/g;
  end.lastIndex = lead ? lead[0].length : 0;
  for (let found = end.exec(masked); found; found = end.exec(masked)) {
    if (ABBREVIATION.test(masked.slice(0, found.index))) continue;
    return { headline: text.slice(0, found.index + 1), rest: text.slice(found.index + 1).trim() };
  }
  return { headline: text, rest: "" };
}

const pad = (depth) => "  ".repeat(depth);

// Blocks as HTML lines at the given depth; a list item of one paragraph keeps it on the item's line.
function blocksHtml(blocks, depth, paragraphAttributes = "") {
  return blocks.flatMap((block) => {
    if (block.type === "p") return [`${pad(depth)}<p${paragraphAttributes}>${inlineHtml(block.text)}</p>`];
    if (block.type === "rule") return [`${pad(depth)}<hr>`];
    const tag = block.ordered ? "ol" : "ul";
    const items = block.items.map((item) => (item.length === 1 && item[0].type === "p"
      ? [`${pad(depth + 1)}<li>${inlineHtml(item[0].text)}</li>`]
      : [`${pad(depth + 1)}<li>`, ...blocksHtml(item, depth + 2), `${pad(depth + 1)}</li>`]));
    return [`${pad(depth)}<${tag}>`, ...items.flat(), `${pad(depth)}</${tag}>`];
  });
}

// The headings the page translates and counts, in the order a release's count line lists them.
// Their words live in page/i18n/en.js beside the other texts the Spanish page translates.
// Any other heading shows as written, in English.
const COUNTED = ["Breaking", "Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];

const entryCount = (blocks) => blocks.filter((b) => b.type === "list").reduce((n, b) => n + b.items.length, 0);

// A release's count line, "2 new features, 1 fix", or null when it has no counted section.
function countsHtml(sections) {
  const totals = new Map();
  for (const { heading, blocks } of sections) {
    if (COUNTED.includes(heading)) totals.set(heading, (totals.get(heading) ?? 0) + entryCount(blocks));
  }
  const parts = COUNTED.filter((heading) => totals.get(heading) > 0).map((heading) => {
    const count = totals.get(heading);
    const key = `changelog.count.${heading.toLowerCase()}.${count === 1 ? "one" : "other"}`;
    return `${count} <span data-t="${key}">${english[key]}</span>`;
  });
  return parts.length ? `${pad(4)}<p class="release-counts">${parts.join(", ")}</p>` : null;
}

// An entry is its headline, with the rest of its text folded behind it when there is any.
function entryHtml(item) {
  const [first, ...more] = item;
  const { headline, rest } = first?.type === "p" ? splitHeadline(first.text) : { headline: "", rest: "" };
  const folded = [...(rest ? [{ type: "p", text: rest }] : []), ...(first?.type === "p" ? more : item)];
  if (!folded.length) return [`${pad(5)}<li>${inlineHtml(headline)}</li>`];
  return [
    `${pad(5)}<li><details>`,
    `${pad(6)}<summary>${inlineHtml(headline)}</summary>`,
    ...blocksHtml(folded, 6),
    `${pad(5)}</details></li>`,
  ];
}

function sectionHtml({ heading, blocks }) {
  const label = COUNTED.includes(heading) ? ` data-t="changelog.section.${heading.toLowerCase()}"` : ' lang="en"';
  const isEntryList = blocks.length === 1 && blocks[0].type === "list" && !blocks[0].ordered;
  const body = isEntryList
    ? [`${pad(4)}<ul class="entries" lang="en">`, ...blocks[0].items.flatMap(entryHtml), `${pad(4)}</ul>`]
    : [`${pad(4)}<div class="section-text" lang="en">`, ...blocksHtml(blocks, 5), `${pad(4)}</div>`];
  return [`${pad(4)}<h4${label}>${inlineHtml(heading)}</h4>`, ...body];
}

// One release: its head (the version, which is also its anchor and the link to it, the date
// and the count line) beside its body (the description and the sections).
function releaseHtml({ version, date, title, summary, sections }) {
  const head = [`${pad(4)}<h3><a href="#${version}">${version}</a></h3>`];
  if (date) head.push(`${pad(4)}<p class="release-date"><time datetime="${date}">${date}</time></p>`);
  const counts = countsHtml(sections);
  if (counts) head.push(counts);
  const body = [];
  if (title) body.push(`${pad(4)}<p class="release-title" lang="en">${inlineHtml(title)}</p>`);
  body.push(...blocksHtml(summary, 4, ' class="release-summary" lang="en"'), ...sections.flatMap(sectionHtml));
  return [
    `${pad(2)}<article class="release" id="${version}">`,
    `${pad(3)}<div class="release-head">`, ...head, `${pad(3)}</div>`,
    `${pad(3)}<div class="release-body">`, ...body, `${pad(3)}</div>`,
    `${pad(2)}</article>`,
  ].join("\n");
}

const RELEASES = /([ \t]*<!-- changelog:releases -->\n)[\s\S]*?([ \t]*<!-- \/changelog:releases -->)/;

// The changelog page with its releases filled in between the changelog:releases markers.
// The markers keep their own lines, so a second run rewrites the same text.
export function fillChangelog(html, releases) {
  if (!RELEASES.test(html)) throw new Error("no changelog:releases markers in the page");
  const body = releases.map(releaseHtml).join("\n");
  return html.replace(RELEASES, (match, open, close) => `${open}${body}\n${close}`);
}
