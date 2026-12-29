// A Markdown section the repo moved without editing it, whose text the templates changed: git's line merge
// reports a clash at the section's old place, though the old text still stands word for word at the new one.
// moved.py is the Python twin; a test runs both on the same cases.

import { BLANK, MARKER_LINE, bare, clashFrom, keptSections } from "./keep.js";

const HEADING = /^#{1,6}[ \t]/;

// The merge as parts in order. Each part's `lines` are the repo's side; a clash also has the `base` and
// `theirs` sides, and `raw`, its lines with git's markers.
function partsOf(lines, labels) {
  const names = lines.map(bare);
  const parts = [];
  let plain = [];
  for (let at = 0; at < lines.length; at++) {
    const clash = clashFrom(names, at, labels);
    if (clash === null) {
      plain.push(lines[at]);
      continue;
    }
    const { middle, split, end } = clash;
    parts.push({ lines: plain }, {
      lines: lines.slice(at + 1, middle),
      base: lines.slice(middle + 1, split),
      theirs: lines.slice(split + 1, end),
      raw: lines.slice(at, end + 1),
    });
    plain = [];
    at = end;
  }
  return [...parts, { lines: plain }];
}

// The lines, without the blank ones at either end.
function trimmed(lines) {
  const hasText = (line) => !BLANK.test(line);
  const first = lines.findIndex(hasText);
  return first < 0 ? [] : lines.slice(first, lines.findLastIndex(hasText) + 1);
}

// The heading the line at `at` stands under, which is the line itself when it is one.
const headingAt = (lines, at) => lines.slice(0, at + 1).findLast((line) => HEADING.test(line));

// Where `text` stands in `lines`, and under which heading. Null unless both occur exactly once.
function placeOf(text, lines) {
  const fits = lines.flatMap((_, at) => (text.every((line, i) => lines[at + i] === line) ? [at] : []));
  const heading = fits.length === 1 ? headingAt(lines, fits[0]) : undefined;
  if (heading === undefined || lines.filter((line) => line === heading).length !== 1) return null;
  return { at: fits[0], heading };
}

// Whether the new text holds the old one's headings and no others, and opens in the same section. Text of a
// neighbouring section that git put in the same clash would otherwise move along with it.
function hasSameSections(old, now) {
  const headings = (lines) => lines.filter((line) => HEADING.test(line)).join("\n");
  return headings(old) === headings(now) && HEADING.test(old[0]) === HEADING.test(now[0]);
}

// Whether any of the `count` lines from `at` belongs to a kept section, its markers included.
const touchesKept = (lines, at, count) => keptSections(lines.join("\n"), "the merged text")
  .some(([first, last]) => first <= at + count && last > at);

// Where the text a clash is about stands now: its part, its place there and its length. Null unless it is in the
// section it had in `base`, outside every clash and kept section, while the clash is in another section, and
// the templates' text brings no other section with it.
function movedPlace(clash, parts, base) {
  const [old, changed] = [clash.base, clash.theirs].map((lines) => trimmed(lines).map(bare));
  if (old.length === 0 || changed.length === 0 || !hasSameSections(old, changed)) return null;
  const rows = parts.flatMap((part) => part.lines.map((_, at) => ({ part, at })));
  const repo = parts.flatMap((part) => part.lines.map(bare));
  const [before, now] = [placeOf(old, base), placeOf(old, repo)];
  if (before === null || now === null || before.heading !== now.heading) return null;
  const clashAt = parts.slice(0, parts.indexOf(clash)).flatMap((part) => part.lines).length;
  const isSameSection = headingAt(repo, clashAt - 1) === now.heading
    || clash.lines.some((line) => bare(line) === now.heading);
  const { part, at } = rows[now.at];
  const isInOnePart = rows[now.at + old.length - 1].part === part && part.base === undefined;
  if (isSameSection || !isInOnePart || touchesKept(repo, now.at, old.length)) return null;
  return { part, at, count: old.length };
}

// Settles each clash of a `git merge-file --diff3` result, { text, conflicts }, that is about text the repo only
// moved: the templates' new text takes the old one's place in the section it moved with, and the repo's side stays
// where the clash was. Every other clash stays as it is. `labels` and `texts` are the merge's own, the repo's
// first. Settles none when a text holds a line that reads as a marker, since git's markers then cannot be told
// from it.
export function settleMovedClashes(merged, labels, texts) {
  if (!merged.conflicts || texts.some((text) => MARKER_LINE.test(text))) return merged;
  const parts = partsOf(merged.text.split("\n"), labels);
  const base = texts[1].split("\n").map(bare);
  const ending = texts[0].includes("\r\n") ? "\r" : "";
  let { conflicts } = merged;
  for (const clash of parts.filter((part) => part.base !== undefined)) {
    const place = movedPlace(clash, parts, base);
    if (place === null) continue;
    const { part, at, count } = place;
    const text = trimmed(clash.theirs).map((line) => bare(line) + ending);
    // The file's last line may have no line ending.
    if (!part.lines[at + count - 1].endsWith("\r")) text.push(bare(text.pop()));
    part.lines.splice(at, count, ...text);
    clash.base = undefined;
    conflicts--;
  }
  const lines = parts.flatMap((part) => (part.base === undefined ? part.lines : part.raw));
  return { text: lines.join("\n"), conflicts };
}
