// The parts of a set-up repo that belong to the project, which
// /bindwright:update never changes: whole files listed in .bindwright/owned,
// and sections of shared files between keep markers. keep.py is the Python
// twin; a test runs both on the same cases.

export const OWNED = ".bindwright/owned";

// One pattern per line, a repo path from the root; blank lines and lines
// starting with # are skipped. `*` matches within one path segment, `**`
// across segments, `?` one character other than "/", and a pattern ending
// in "/" covers everything under that folder.
export function ownedPatterns(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.replace(/^\/+/, ""));
}

const SPECIAL = /[.+^${}()|[\]\\]/;

function patternRegex(pattern) {
  let out = "";
  const p = pattern.endsWith("/") ? `${pattern}**` : pattern;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*" && p[i + 1] === "*") {
      // "**/" also matches no folder at all, so "a/**/b" covers "a/b".
      out += p[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += p[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += SPECIAL.test(c) ? `\\${c}` : c;
    }
  }
  // "u": `?` is one character, as in Python, not half of an emoji.
  return new RegExp(`^${out}$`, "su");
}

// True when the repo path matches any pattern from ownedPatterns.
export function isOwned(path, patterns) {
  return patterns.some((p) => patternRegex(p).test(path));
}

const OPEN = "bindwright:keep";
const CLOSE = "bindwright:end-keep";

// A line holding `bindwright:keep` opens a kept section and a line holding
// `bindwright:end-keep` closes it, inside whatever comment the file's
// language uses. Returns [first, last] line numbers (1-based, marker lines
// included). Nested, unopened or unclosed markers fail, naming the line.
export function keptSections(text, file) {
  const sections = [];
  let open = 0;
  text.split("\n").forEach((line, i) => {
    const n = i + 1;
    if (line.includes(CLOSE)) {
      if (!open) throw new Error(`${file} line ${n}: ${CLOSE} without a ${OPEN} before it`);
      sections.push([open, n]);
      open = 0;
    } else if (line.includes(OPEN)) {
      if (open) throw new Error(`${file} line ${n}: ${OPEN} inside the section opened on line ${open}`);
      open = n;
    }
  });
  if (open) throw new Error(`${file} line ${open}: ${OPEN} is never closed`);
  return sections;
}

export const BLANK = /^[ \t\r]*$/;

// The line without the carriage return a Windows line ending leaves on it.
export const bare = (line) => (line.endsWith("\r") ? line.slice(0, -1) : line);

// Whether every line is blank or part of a kept section that opens and closes here.
function isOnlyKept(lines) {
  let isInside = false;
  for (const line of lines) {
    if (line.includes(CLOSE)) {
      if (!isInside) return false;
      isInside = false;
    } else if (line.includes(OPEN)) {
      if (isInside) return false;
      isInside = true;
    } else if (!isInside && !BLANK.test(line)) {
      return false;
    }
  }
  return !isInside;
}

// A line that may be a table row or indented code, where the templates can set again what a kept section sets.
// Indented code always has a tab or four spaces in a row, also behind a quote or list marker.
const NOT_PROSE = /\||\t| {4}/;

// A code fence at the left edge, and the lines that may start code any other way: a fence further in or a
// line that holds two, HTML for code or a comment left open, and any line that starts with `<`, since it may
// open an HTML block, where a fence opens nothing. A comment that closes on its line opens none.
const FENCE = /^(?:`{3,}(?=[^`]*$)|~{3,})/;
const OTHER_FENCE = /^[\uFEFF \t>*+\-0-9.)]+(?:`{3}|~{3})|\r[^\n]/;
const CODE_HTML = /<(?:pre|script|style|textarea|code|samp|kbd|tt)\b|<!--(?![^\n]*-->)/i;
const HTML_BLOCK = /^[\uFEFF ]*<(?!!--[^\n]*-->)/;
const UNSURE = "?";

// The fence still open after a line: its characters, "" for none, or UNSURE for good once a line may
// have started code in a way not followed here, since one question too many beats settling inside code.
export function fenceAfter(open, line) {
  if (open === UNSURE || OTHER_FENCE.test(line) || CODE_HTML.test(line)) return UNSURE;
  if (!open && HTML_BLOCK.test(line)) return UNSURE;
  const [mark] = FENCE.exec(line) ?? [""];
  if (!open) return mark;
  return mark.startsWith(open) && BLANK.test(line.slice(mark.length)) ? "" : open;
}

// The lines that settle a clash where the repo only put kept sections above or below lines the
// templates changed: the sections stay, and the templates' lines take the place of the old ones.
// Null when the repo changed anything else there, or when the old lines fit in more than one spot.
function besideKept(ours, base, theirs) {
  if ([...base, ...theirs].some((line) => NOT_PROSE.test(line))) return null;
  if (base.length === 0 || !ours.some((line) => line.includes(OPEN))) return null;
  const fits = [];
  for (let at = 0; at + base.length <= ours.length; at++) {
    if (!base.every((line, i) => ours[at + i] === line)) continue;
    const above = ours.slice(0, at);
    const below = ours.slice(at + base.length);
    if (isOnlyKept(above) && isOnlyKept(below)) fits.push([...above, ...theirs, ...below]);
  }
  return fits.length === 1 ? fits[0] : null;
}

// The first line of a bulleted list item at the left edge. Numbered ones are out, since an added one shifts the
// rest, and so is a line of bullets alone: `- - -` draws a rule.
const ITEM = /^[-*+] (?![-*+ \t\r]*$)[^ \t\r]/;

// Whether the item above line `at` may run on there, right below it or after blank lines, so it is longer than a
// line. Another clash may hold the rest of it.
function runsOn(lines, at) {
  const next = lines.findIndex((line, i) => i >= at && !BLANK.test(line));
  return next >= 0 && !ITEM.test(lines[next]) && (next === at || /^(?:[ \t]|<{7} )/.test(lines[next]));
}

// `reworded` with the items `added` has beyond `base` put in at their places, null unless `added` holds every item of
// `base` as it was, in order, and more. Null too when an item one side changed or added already stands in the other
// side's whole text, `rewordedText` or `addedText`, since the merge would then hold it twice.
function withAdded(reworded, base, added, rewordedText, addedText) {
  const out = [];
  let at = 0;
  for (const item of added) {
    if (at < base.length && item === base[at]) out.push(reworded[at++]);
    else if (rewordedText.split("\n").includes(item)) return null;
    else out.push(item);
  }
  const addedLines = addedText.split("\n");
  if (reworded.some((item, i) => item !== base[i] && addedLines.includes(item))) return null;
  return at === base.length && added.length > base.length ? out : null;
}

// The lines that settle a clash between list items where one side only added items and the other holds as many as
// before. Those pair up by place, also when one was dropped and another added: each line keeps its new wording and
// the added ones stay beside it. Null for anything else, as when both sides changed the same item.
function besideReworded([ours, base, theirs], texts) {
  if (base.length === 0 || ![...ours, ...base, ...theirs].every((line) => ITEM.test(line))) return null;
  if (ours.length === base.length) return withAdded(ours, base, theirs, texts[0], texts[2]);
  return theirs.length === base.length ? withAdded(theirs, base, ours, texts[2], texts[0]) : null;
}

// A line of a text that reads as one git writes around a clash.
export const MARKER_LINE = /(?:^|\n)(?:<{7} |\|{7} |>{7} |={7}\r?(?:\n|$))/;

// How a text with front matter opens, and the line at each end of it. Editors put a byte-order mark before
// the first and spaces after either, so both are read loosely: a miss would settle a clash between two keys.
export const FRONT_OPENER = /^\uFEFF?\s*---/;
export const FRONT_EDGE = /^\uFEFF?---[ \t]*\r?$/;

// Where the clash that opens on line `at` of a `git merge-file --diff3` result has its other marker lines, null
// when none opens there. `lines` come without their line endings; `labels` are the merge's own, the repo's first.
export function clashFrom(lines, at, [ours, base, theirs]) {
  if (lines[at] !== `<<<<<<< ${ours}`) return null;
  const middle = lines.indexOf(`||||||| ${base}`, at);
  const split = middle < 0 ? -1 : lines.indexOf("=======", middle);
  const end = split < 0 ? -1 : lines.indexOf(`>>>>>>> ${theirs}`, split);
  return end < 0 ? null : { middle, split, end };
}

// Git reports changes on neighbouring lines as a clash, so a kept section right beside a line the templates
// changed clashes though neither side touched the other's text, and so does a list item one side added beside
// one the other side reworded. Settles those clashes in a `git merge-file --diff3` result, { text, conflicts },
// and leaves every other one as it is. `labels` and `texts` are the merge's own, the repo's first. Settles none
// when a text holds a line that reads as a marker, since git's markers then cannot be told from it. Settles
// none in code or front matter either, whose lines the templates may set again: front matter ends at its second
// edge line outside every clash, and a clash that holds a fence leaves the rest of the text unsure.
export function settleKeptClashes(merged, labels, texts) {
  if (!merged.conflicts || texts.some((text) => MARKER_LINE.test(text))) return merged;
  const lines = merged.text.split("\n");
  const names = lines.map(bare);
  let edges = texts.some((text) => FRONT_OPENER.test(text)) ? 2 : 0;
  let fence = "";
  const out = [];
  let conflicts = 0;
  for (let at = 0; at < lines.length; at++) {
    const clash = clashFrom(names, at, labels);
    if (clash === null) {
      fence = fenceAfter(fence, lines[at]);
      if (edges && !fence && FRONT_EDGE.test(lines[at])) edges--;
      out.push(lines[at]);
      continue;
    }
    const { middle, split, end } = clash;
    if (lines.slice(at + 1, end).some((line) => fenceAfter("", line))) fence = UNSURE;
    const sides = [lines.slice(at + 1, middle), lines.slice(middle + 1, split), lines.slice(split + 1, end)];
    const beside = () => (runsOn(lines, end + 1) ? null : besideReworded(sides, texts));
    const settled = edges || fence ? null : (besideKept(...sides) ?? beside());
    if (settled === null) conflicts++;
    out.push(...(settled ?? lines.slice(at, end + 1)));
    at = end;
  }
  return { text: out.join("\n"), conflicts };
}
