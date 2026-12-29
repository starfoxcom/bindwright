// A Markdown section the repo moved without editing it, whose text the templates changed: git's line merge
// reports a clash at the section's old place, though the old text still stands word for word at the new one.
// moved.py is the Python twin; a test runs both on the same cases.

import {
  BLANK, FRONT_EDGE, FRONT_OPENER, MARKER_LINE, bare, clashFrom, fenceAfter, keptSections,
} from "./keep.js";

const HEADING = /^(#{1,6})(?:[ \t]|$)/;
// Any line that may read as a heading, in code or not, and one that underlines the heading above it or draws a rule.
const HEADING_LIKE = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|<h[1-6])/i;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;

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

const hasText = (line) => !BLANK.test(line);

// The lines, without the blank ones at either end.
function trimmed(lines) {
  const first = lines.findIndex(hasText);
  return first < 0 ? [] : lines.slice(first, lines.findLastIndex(hasText) + 1);
}

// Whether both texts open with the same line and hold the same headings, or lines that may read as one. Text the
// templates added before the section, or a section they added beside it, would otherwise move along with it.
function isSameSection(old, now) {
  const headings = (lines) => lines.filter((line, i) => HEADING_LIKE.test(line)
    || lines.slice(i, i + 2).some((near) => UNDERLINE.test(near))).join("\n");
  return old[0] === now[0] && headings(old) === headings(now);
}

// The level of each line that is a `#` heading, 0 for any other line, one in code or front matter included.
function headingLevels(lines) {
  let fence = "";
  let isInFront = FRONT_OPENER.test(lines[0]);
  return lines.map((line, at) => {
    if (isInFront) {
      isInFront = at === 0 || !FRONT_EDGE.test(line);
      return 0;
    }
    fence = fenceAfter(fence, line);
    return fence === "" ? HEADING.exec(line)?.[1].length ?? 0 : 0;
  });
}

// Whether the `count` lines from `at` open with a heading and run up to the next one that is no part of them, or to
// the end of the text.
function isWhole(lines, at, count) {
  const levels = headingLevels(lines);
  const next = lines.findIndex((line, i) => i >= at + count && hasText(line));
  const highest = Math.min(...levels.slice(at, at + count).filter(Boolean));
  return levels[at] > 0 && (next < 0 || (levels[next] > 0 && levels[next] <= highest));
}

// Where a section stands in `lines`, -1 unless it is there word for word as a whole one and its heading stands only
// once.
function placeOf(section, lines) {
  const at = lines.indexOf(section[0]);
  const isOnce = at >= 0 && lines.indexOf(section[0], at + 1) < 0;
  const isThere = isOnce && section.every((line, i) => lines[at + i] === line);
  return isThere && isWhole(lines, at, section.length) ? at : -1;
}

// Whether any of the `count` lines from `at` belongs to a kept section, its markers included. Markers that do not
// pair up may keep any line, so they count as touching: the clash stays and the update goes on.
function touchesKept(lines, at, count) {
  try {
    return keptSections(lines.join("\n"), "the merged text")
      .some(([first, last]) => first <= at + count && last > at);
  } catch {
    return true;
  }
}

// Where the section a clash is about stands now: its part, its place there and its length. Null unless the clash
// covers a whole section of `base`, its heading included, where the repo has nothing now, that section stands
// whole in the repo's text outside every clash and kept section, and the clash holds the same section of
// `templates`, whole too: git may have merged the rest of it at the old place.
function movedPlace(clash, parts, base, templates) {
  const [old, changed] = [clash.base, clash.theirs].map((lines) => trimmed(lines).map(bare));
  if (clash.lines.some(hasText) || old.length === 0 || changed.length === 0) return null;
  if (!isSameSection(old, changed)) return null;
  const rows = parts.flatMap((part) => part.lines.map((_, at) => ({ part, at })));
  const repo = parts.flatMap((part) => part.lines.map(bare));
  const now = placeOf(old, repo);
  if (now < 0 || placeOf(old, base) < 0 || placeOf(changed, templates) < 0) return null;
  const { part, at } = rows[now];
  const isInOnePart = rows[now + old.length - 1].part === part && part.base === undefined;
  if (!isInOnePart || touchesKept(repo, now, old.length)) return null;
  return { part, at, count: old.length };
}

// Settles each clash of a `git merge-file --diff3` result, { text, conflicts }, that is about a section the repo
// only moved: the templates' new text takes the old one's place where it now stands, and nothing is left where
// the clash was. Every other clash stays as it is. `labels` and `texts` are the merge's own, the repo's
// first. Settles none when a text holds a line that reads as a marker, since git's markers then cannot be told
// from it.
export function settleMovedClashes(merged, labels, texts) {
  if (!merged.conflicts || texts.some((text) => MARKER_LINE.test(text))) return merged;
  const parts = partsOf(merged.text.split("\n"), labels);
  const [base, templates] = texts.slice(1).map((text) => text.split("\n").map(bare));
  const ending = texts[0].includes("\r\n") ? "\r" : "";
  let { conflicts } = merged;
  for (const clash of parts.filter((part) => part.base !== undefined)) {
    const place = movedPlace(clash, parts, base, templates);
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
