// Reads CHANGELOG.md into the releases the changelog page lists, newest first:
//   { version, date, title, summary, sections: [{ heading, entries: [{ headline, text }] }] }
// `headline` is an entry's bold lead (or its whole first line when it has none) and `text`
// the rest of the entry. Both stay Markdown; inlineHtml turns one line of it into HTML.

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
