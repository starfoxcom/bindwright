// A Markdown section the repo moved without editing it, whose text the templates changed: git's line merge
// reports a clash at the section's old place, though the old text still stands word for word at the new one.
// moved.py is the Python twin; a test runs both on the same cases.

import { BLANK, MARKER_LINE, bare, clashFrom, fenceAfter, keptSections } from "./keep.js";

// A line that opens a section, underlines its heading or draws a rule between two.
const EDGE = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:=+|-+)[ \t]*$)/;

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

// Where a section stands in `lines`, -1 unless it is there word for word and its first line stands only once.
function placeOf(section, lines) {
  const at = lines.indexOf(section[0]);
  const isOnce = at >= 0 && lines.indexOf(section[0], at + 1) < 0;
  return isOnce && section.every((line, i) => lines[at + i] === line) ? at : -1;
}

// Whether both texts open a section and hold the same section edges. Text the templates added before the section,
// or a section they added beside it, would otherwise move along with it.
function isSameSection(old, now) {
  const edges = (lines) => lines.filter((line) => EDGE.test(line)).join("\n");
  return EDGE.test(old[0]) && EDGE.test(now[0]) && edges(old) === edges(now);
}

// Whether the `count` lines from `at` run up to the next section or the end of the text, both ends outside code,
// where a comment reads as a heading.
function isWhole(lines, at, count) {
  const isInCode = [at, at + count].some((end) => lines.slice(0, end).reduce(fenceAfter, "") !== "");
  const next = lines.slice(at + count).find(hasText);
  return !isInCode && (next === undefined || EDGE.test(next));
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
// whole in the repo's text outside every clash and kept section, and the templates' text is the same section.
function movedPlace(clash, parts, base) {
  const [old, changed] = [clash.base, clash.theirs].map((lines) => trimmed(lines).map(bare));
  if (clash.lines.some(hasText) || old.length === 0 || changed.length === 0) return null;
  if (!isSameSection(old, changed) || !isWhole(changed, 0, changed.length)) return null;
  const rows = parts.flatMap((part) => part.lines.map((_, at) => ({ part, at })));
  const repo = parts.flatMap((part) => part.lines.map(bare));
  const [before, now] = [placeOf(old, base), placeOf(old, repo)];
  if (before < 0 || now < 0) return null;
  if (!isWhole(base, before, old.length) || !isWhole(repo, now, old.length)) return null;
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
