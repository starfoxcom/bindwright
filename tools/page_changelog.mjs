// Reads CHANGELOG.md into the releases the changelog page lists, newest first:
//   { version, date, title, summary, sections: [{ heading, entries: [{ headline, text }] }] }
// `headline` is an entry's bold lead (or its whole first line when it has none) and `text`
// the rest of the entry. Both stay Markdown; inlineHtml turns one line of it into HTML.

import english from "../page/i18n/en.js";

const RELEASE = /^## \[(v[\d.]+)\]\s*(?:[—-]\s*(\d{4}-\d{2}-\d{2}))?\s*(?:[—-]\s*(.+))?$/;
const SECTION = /^### (.+)$/;
const ENTRY = /^[-*] (.*)$/;
const BOLD_LEAD = /^\*\*(.+?)\*\*\s*(.*)$/;

function newRelease([, version, date = null, title = null]) {
  return { version, date, title, summary: [], sections: [] };
}

function splitEntry(lines) {
  const joined = lines.join("\n").trim();
  const lead = BOLD_LEAD.exec(joined.split("\n")[0]);
  if (lead) {
    const rest = [lead[2], ...joined.split("\n").slice(1)].join("\n").trim();
    return { headline: lead[1], text: rest };
  }
  const [first, ...rest] = joined.split("\n");
  return { headline: first, text: rest.join("\n").trim() };
}

// One release's body lines, in order, into its summary paragraph and its sections.
function fillRelease(release, lines) {
  let section = null;
  let entry = null;
  const closeEntry = () => {
    if (entry) section.entries.push(splitEntry(entry));
    entry = null;
  };
  for (const line of lines) {
    const heading = SECTION.exec(line);
    if (heading) {
      closeEntry();
      section = { heading: heading[1].trim(), entries: [] };
      release.sections.push(section);
      continue;
    }
    const item = ENTRY.exec(line);
    if (item && section) {
      closeEntry();
      entry = [item[1]];
    } else if (entry && line.trim() !== "") {
      entry.push(line.trim());
    } else if (!section && line.trim() !== "") {
      release.summary.push(line.trim());
    }
  }
  closeEntry();
  release.summary = release.summary.join(" ");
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

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeHtml = (text) => text.replace(/[&<>"]/g, (ch) => ESCAPES[ch]);
const SAFE_URL = /^(https?:\/\/|#)/;

// One line of changelog Markdown as HTML: code spans, bold, links to http(s) or an anchor.
// Code spans are cut out first, so nothing inside one is read as Markdown.
export function inlineHtml(markdown) {
  return markdown.split(/(`[^`]+`)/).map((part) => {
    if (/^`[^`]+`$/.test(part)) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    return escapeHtml(part)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) =>
        SAFE_URL.test(url) ? `<a href="${url}">${label}</a>` : label);
  }).join("");
}

// The headings the page translates and counts, in the order a release's count line lists them.
// Their words live in page/i18n/en.js beside the other texts the Spanish page translates.
// Any other heading shows as written, in English.
const COUNTED = ["Breaking", "Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];

// A release's count line, "2 new features, 1 fix", or null when it has no counted section.
function countsHtml(sections) {
  const totals = new Map();
  for (const { heading, entries } of sections) {
    if (COUNTED.includes(heading)) totals.set(heading, (totals.get(heading) ?? 0) + entries.length);
  }
  const parts = COUNTED.filter((heading) => totals.get(heading) > 0).map((heading) => {
    const count = totals.get(heading);
    const key = `changelog.count.${heading.toLowerCase()}.${count === 1 ? "one" : "other"}`;
    return `${count} <span data-t="${key}">${english[key]}</span>`;
  });
  return parts.length ? `        <p class="release-counts">${parts.join(", ")}</p>` : null;
}

const LIST_LINE = /^(?:([-*])|\d+\.) (.*)$/;

// An entry's text as HTML blocks: each run of list lines becomes a list, any other run a paragraph.
function blocksHtml(text, pad) {
  const blocks = [];
  for (const line of text.split("\n").filter(Boolean)) {
    const item = LIST_LINE.exec(line);
    const kind = item ? (item[1] ? "ul" : "ol") : "p";
    const content = item ? item[2] : line;
    const last = blocks.at(-1);
    if (last?.kind === kind) last.lines.push(content);
    else blocks.push({ kind, lines: [content] });
  }
  return blocks.map(({ kind, lines }) => {
    if (kind === "p") return `${pad}<p>${inlineHtml(lines.join(" "))}</p>`;
    const items = lines.map((line) => `${pad}  <li>${inlineHtml(line)}</li>`);
    return [`${pad}<${kind}>`, ...items, `${pad}</${kind}>`].join("\n");
  });
}

// The issue numbers an entry's text opens with, "(#12)." or "(#12, #13).", belong to its headline.
const LEADING_REFS = /^\((#\d+(?:,\s*#\d+)*)\)\.?\s*/;

// An entry is its headline, with the rest of its text folded behind it when there is any.
function entryHtml(entry) {
  const refs = LEADING_REFS.exec(entry.text);
  const headline = refs ? `${entry.headline} (${refs[1]})` : entry.headline;
  const text = refs ? entry.text.slice(refs[0].length) : entry.text;
  const pad = "          ";
  if (!text) return `${pad}<li>${inlineHtml(headline)}</li>`;
  return [
    `${pad}<li><details>`,
    `${pad}  <summary>${inlineHtml(headline)}</summary>`,
    ...blocksHtml(text, `${pad}  `),
    `${pad}</details></li>`,
  ].join("\n");
}

function sectionHtml({ heading, entries }) {
  const label = COUNTED.includes(heading)
    ? ` data-t="changelog.section.${heading.toLowerCase()}"`
    : ' lang="en"';
  return [
    `        <h4${label}>${inlineHtml(heading)}</h4>`,
    '        <ul class="entries" lang="en">',
    ...entries.map(entryHtml),
    "        </ul>",
  ].join("\n");
}

// One release: its head (the version, which is also its anchor and the link to it, the date
// and the count line) beside its body (the description and the sections).
function releaseHtml({ version, date, title, summary, sections }) {
  const head = [`        <h3><a href="#${version}">${version}</a></h3>`];
  if (date) head.push(`        <p class="release-date"><time datetime="${date}">${date}</time></p>`);
  const counts = countsHtml(sections);
  if (counts) head.push(counts);
  const body = [];
  if (title) body.push(`        <p class="release-title" lang="en">${inlineHtml(title)}</p>`);
  if (summary) body.push(`        <p class="release-summary" lang="en">${inlineHtml(summary)}</p>`);
  body.push(...sections.map(sectionHtml));
  return [
    `    <article class="release" id="${version}">`,
    '      <div class="release-head">', ...head, "      </div>",
    '      <div class="release-body">', ...body, "      </div>",
    "    </article>",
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
