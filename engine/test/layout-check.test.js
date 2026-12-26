// The layout check (helper/hooks/layout-check.mjs). The browser lookup runs everywhere;
// the page checks run only where Chrome, Chromium or Edge is installed, which the CI
// Ubuntu image has, and skip with the reason elsewhere.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { browserProcesses, usesProfile } from "../../helper/hooks/browser-cleanup.mjs";
import { findBrowser } from "../../helper/hooks/layout-check.mjs";

const CLI = fileURLToPath(new URL("../../helper/hooks/layout-check.mjs", import.meta.url));
// Covers the check's own 90 s wait for a cold browser start, plus the page loads.
const SPAWN_TIMEOUT_MS = 180000;
const browser = findBrowser(process.env, process.platform);
const SKIP = browser ? false : "no Chrome, Chromium or Edge installed";

function withFolder(run) {
  const folder = mkdtempSync(join(tmpdir(), "layout-check-browser-"));
  try {
    run(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("findBrowser prefers BROWSER_PATH over a browser on PATH", () => {
  withFolder((folder) => {
    writeFileSync(join(folder, "chromium"), "");
    const env = { BROWSER_PATH: join(folder, "fake-chrome"), PATH: folder };
    assert.equal(findBrowser(env, "linux"), join(folder, "fake-chrome"));
  });
});

test("findBrowser finds a Linux browser by name on PATH", () => {
  withFolder((folder) => {
    writeFileSync(join(folder, "chromium"), "");
    assert.equal(findBrowser({ PATH: folder }, "linux"), join(folder, "chromium"));
  });
});

test("findBrowser returns null when no browser is on PATH", () => {
  withFolder((folder) => {
    assert.equal(findBrowser({ PATH: folder }, "linux"), null);
  });
});

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

function pageHtml(body, head = "") {
  return `<!doctype html><html><head><meta charset="utf-8">${VIEWPORT}${head}` +
    `<title>Layout</title></head><body>${body}</body></html>`;
}

// Each fixture is one small page; the layout check runs on it through the real CLI.
const CLEAN_TWO_COLUMN =
  '<div style="display:flex;flex-wrap:wrap;gap:16px">' +
  '<main style="flex:1 1 280px"><h1>Title</h1><p>Body text for the main column.</p></main>' +
  '<aside style="flex:0 1 240px"><p>Side column text.</p></aside></div>';

const OVERLAPPING_BOXES =
  '<div id="a" style="position:absolute;top:100px;left:0;width:200px;height:80px">' +
  "First box text</div>" +
  '<div id="b" style="position:absolute;top:120px;left:50px;width:200px;height:80px">' +
  "Second box text</div>";

const WIDE_ELEMENT = '<div style="width:2000px">Wide element</div>';

const LONG_WORD_IN_BOX =
  '<div style="width:120px;border:1px solid">' +
  "Pneumonoultramicroscopicsilicov</div>";

const FIXED_HEADER_OVER_CONTENT =
  '<header style="position:fixed;top:0;left:0;right:0;height:56px;background:#fff">' +
  "<h1>Site name</h1></header>" +
  "<main><p>Content that starts under the header.</p></main>";

const WRAPPED_CODE_SPANS =
  '<p style="width:180px">Run <code>first</code> then ' +
  "<code>a code span long enough to wrap onto the next line</code> " +
  "and <code>third</code> after it.</p>";

const WRAPPED_BESIDE_NUMBER =
  '<h2 style="font:700 64px/1 sans-serif;width:300px"><b>1.</b> ' +
  "<span>A fresh session already knows what comes next</span></h2>";

const WRAPPED_IN_PAINTED_HEADING = WRAPPED_BESIDE_NUMBER
  .replace("width:300px", "width:300px;background:#eee;border-bottom:1px solid");

const CARD_OVER_HEADING =
  '<div style="font:700 64px/1 sans-serif"><div><b>Crispy</b></div>' +
  '<div style="background:#eee;margin-top:-4px"><div><i>jumping</i></div></div></div>';

// Without a position of its own the card's background is painted behind the heading's letters.
const CARD_ON_TOP_OF_HEADING = CARD_OVER_HEADING
  .replace("margin-top:-4px", "position:relative;margin-top:-12px");

const HIGHLIGHT_OVER_LINE_ABOVE =
  '<h2 style="font:700 64px/1 sans-serif;width:300px"><b>Crispy</b> ' +
  "<mark>jumping</mark></h2>";

const HIGHLIGHT_AROUND_INNER_ELEMENT =
  '<h2 style="font:700 64px/1 sans-serif;width:300px"><b>Crispy</b> ' +
  "<mark><i>jumping</i></mark></h2>";

const HIGHLIGHT_BY_PSEUDO_ELEMENT =
  '<style>.hl{position:relative;z-index:0}.hl::before{content:"";position:absolute;inset:0;' +
  "z-index:-1;background:gold}</style>" +
  HIGHLIGHT_OVER_LINE_ABOVE.replace("<mark>", '<span class="hl">').replace("</mark>", "</span>");

const LAYER = '<i style="position:absolute;inset:0;z-index:-1;background:gold"></i>';

const HIGHLIGHT_BY_EMPTY_LAYER = HIGHLIGHT_OVER_LINE_ABOVE
  .replace("<mark>", `<span style="position:relative;z-index:0">${LAYER}`)
  .replace("</mark>", "</span>");

const HIGHLIGHT_BY_EMPTY_ELEMENTS_PSEUDO = HIGHLIGHT_BY_PSEUDO_ELEMENT
  .replace(".hl::before", ".hl i::before")
  .replace('<span class="hl">', '<span class="hl"><i></i>');

const HIGHLIGHT_ON_THE_HEADING =
  '<style>h2{position:relative}h2::before{content:"";position:absolute;left:0;bottom:0;' +
  "width:100%;height:72px;background:gold}h2 span{position:relative}</style>" +
  HIGHLIGHT_OVER_LINE_ABOVE.replace("<mark>", "<span>").replace("</mark>", "</span>");

const BAR_BESIDE_THE_HEADING =
  '<div style="position:relative;width:300px">' +
  HIGHLIGHT_OVER_LINE_ABOVE.replace("<mark>", "<i>").replace("</mark>", "</i>") +
  '<div style="position:absolute;left:0;bottom:0;width:100%;height:72px;background:gold"></div></div>';

const OUTLINE_OVER_LINE_ABOVE = HIGHLIGHT_OVER_LINE_ABOVE
  .replace("<mark>", '<span style="outline:6px solid gold">')
  .replace("</mark>", "</span>");

const WRAPPED_OVER_BACKDROP =
  `<section style="position:relative;z-index:0">${LAYER}${WRAPPED_BESIDE_NUMBER}</section>`;

const MOVED_BY_SCRIPT = `<div id="moving">${WRAPPED_BESIDE_NUMBER}</div><script>` +
  "const move = () => { moving.style.transform = `translateY(${Math.random() * 40}px)`;" +
  " requestAnimationFrame(move); }; move();</script>";

// Everything an element paints besides plain letters, one heading each.
const DECORATED_LETTERS = [
  ["<span>", '<span style="border-bottom:3px solid">'],
  ["<b>", '<b style="outline:1px solid">'],
  ["<span>", '<span style="background:linear-gradient(red,blue);background-clip:text;color:transparent">'],
  ["<span>", '<span style="-webkit-text-stroke:2px red">'],
  ["<h2 ", '<h2 class="line" '],
  ["</span>", '<i style="visibility:hidden;position:absolute;left:0">Tip</i></span>'],
  ["<span>", '<span style="opacity:0.4">'],
].reduce((page, [plain, decorated]) => page + WRAPPED_BESIDE_NUMBER.replace(plain, decorated),
  "<style>.line{text-decoration:underline}</style>");

// No rule of the check's own sheet outranks this one.
const SLOW_COLOURS = "<style>#page#page :is(*, #page) { transition: all 60s !important; }</style>";

const TIGHT_HEADING_ON_FULL_SCREENS =
  `<section style="height:100vh">${WRAPPED_BESIDE_NUMBER}</section>`.repeat(2);

const TIGHT_SVG_LINES =
  '<svg width="300" height="160" style="font:700 64px sans-serif"><text y="60">' +
  '<tspan x="0">First</tspan><tspan x="0" dy="60">Second</tspan></text></svg>';

const COVERED_ON_PURPOSE = WRAPPED_BESIDE_NUMBER +
  '<div style="position:fixed;top:60px;left:0;width:100%;height:30px;background:gold">Banner</div>' +
  '<i data-layout-ignore style="position:absolute;top:150px;left:20px;background:gold">Sticker</i>';

// The policy refuses style attributes too, so the heading is styled by a sheet with its nonce.
const STRICT_POLICY = '<meta http-equiv="Content-Security-Policy" ' +
  "content=\"default-src 'none'; style-src 'nonce-page'\">" +
  '<style nonce="page">h2{font:700 64px/1 sans-serif;width:300px}</style>';

const COVER = '<div style="position:absolute;top:262px;left:55px;font:16px/20px sans-serif"><mark>Cover</mark></div>';

const LONG_TEXT_COVERED =
  '<p style="font:16px/20px sans-serif;width:340px"><span>' + "Plain words fill many lines. ".repeat(60) +
  '</span><mark style="position:relative;top:-100px">ab</mark></p>';

const REPLACED_WHEN_TOUCHED = '<div id="live"></div><script>' +
  `const draw = () => { live.innerHTML = '${HIGHLIGHT_OVER_LINE_ABOVE}'; }; draw();` +
  " new MutationObserver(draw).observe(live, { subtree: true, attributes: true });</script>";

const ROTATED_LABEL_COVERED =
  '<div style="position:absolute;top:200px;left:0;width:150px;font:16px/20px sans-serif;' +
  `transform:rotate(-90deg)"><span>A long axis label</span></div>${COVER}`;

const VERTICAL_LABEL_COVERED =
  '<div style="position:absolute;top:150px;left:60px;font:16px/20px sans-serif;' +
  `writing-mode:vertical-rl"><span>A long axis label here</span></div>${COVER}`;

const INLINE_OVERLAP =
  '<p style="font:700 40px/1 sans-serif"><b>First</b>' +
  '<span style="margin-left:-60px">Second</span></p>';

const FAINT_OVERLAP = INLINE_OVERLAP.replace("margin-left:-60px", "margin-left:-60px;opacity:0.4");

const HIGHLIGHT_THAT_STAYS_VISIBLE = HIGHLIGHT_OVER_LINE_ABOVE
  .replace("<mark>", '<mark style="visibility:visible!important">');

const SEE_THROUGH_HIGHLIGHT = HIGHLIGHT_OVER_LINE_ABOVE
  .replace("<mark>", '<mark style="background:rgba(255,255,255,0.9)">');

const PAST_THE_LEFT_EDGE = `<div style="margin-left:-20px">${HIGHLIGHT_OVER_LINE_ABOVE}</div>`;

const INVERTED_OVERLAP = `<section style="filter:invert(1)">${INLINE_OVERLAP}</section>`;
const WHITENED_OVERLAP = INVERTED_OVERLAP.replace("invert(1)", "brightness(0) invert(1)");

const BLENDED_OVERLAP = INVERTED_OVERLAP.replace("filter:invert(1)", "mix-blend-mode:difference;color:white");

const PANEL = '<div style="height:300px;width:300px;overflow:auto;font:16px/20px sans-serif">';

const LABEL_OVER_A_PANEL = `${PANEL}<div style="height:220px">List</div><b>Total</b>` +
  '<div style="height:900px">More</div></div>' +
  '<div style="position:absolute;top:228px;left:0"><mark>A wide label</mark></div>';

// Only the letters at the end of the two lines touch.
const LONG_LINES = '<div style="white-space:nowrap;font:16px/10px sans-serif">' +
  `<b>${"a".repeat(200)}ggggg</b><br><b>${"a".repeat(200)}lllll</b></div>`;
const LONG_LINES_IN_A_NARROW_PANEL = `${PANEL}${LONG_LINES}</div>`;
const LONG_LINES_IN_A_SCROLLING_BODY =
  `<style>html{overflow:hidden}body{height:100vh;overflow:auto}</style>${LONG_LINES}`;

const LONG_LINES_IN_A_TURNED_PANEL = `${PANEL}${LONG_LINES}</div>`.replace("height:300px;width:300px",
  "width:100px;height:300px;padding-left:10px;margin-left:120px;transform:rotate(90deg)")
  .replaceAll("a".repeat(200), "a".repeat(40));

const DRAWN_HIGHLIGHT = "<style>@keyframes draw{to{background-size:100% 100%}}</style>" +
  HIGHLIGHT_OVER_LINE_ABOVE.replace("<mark>",
    '<mark style="background:linear-gradient(gold,gold) 0 0/0 100% no-repeat;animation:draw 1s 60s forwards">');
const BLINKING_HIGHLIGHT = DRAWN_HIGHLIGHT.replace("60s forwards", "60s infinite");

const HIGHLIGHT_BY_A_WEB_COMPONENT = HIGHLIGHT_OVER_LINE_ABOVE.replace("<mark>jumping</mark>",
  '<x-mark><template shadowrootmode="closed"><style>@keyframes draw{to{background-size:100% 100%}}</style>' +
  '<span style="background:linear-gradient(gold,gold) 0 0/0 100% no-repeat;animation:draw 1s 60s forwards">' +
  "<slot></slot></span></template>jumping</x-mark>");

const LINES_OF_AN_ANIMATED_DRAWING = TIGHT_SVG_LINES.replace("</svg>",
  '<rect y="45" width="0" height="30" fill="gold"><animate attributeName="width" to="300" begin="60s" ' +
  'dur="1s" fill="freeze"/></rect></svg>');

const COVER_NOT_PAINTED_YET = '<div style="height:9000px"></div>' + BAR_BESIDE_THE_HEADING
  .replace("height:72px;background:gold\"></div>",
    'height:72px;content-visibility:auto"><p style="margin:0;height:72px;background:gold"></p></div>');

const DECORATION_NOT_PAINTED_YET = COVER_NOT_PAINTED_YET.replace(/<p style="margin:0.*?<\/p>/, "")
  .replace("<div style=\"position:absolute", '<div class="late" style="position:absolute') +
  '<style>.late::before{content:"";display:block;height:72px;background:gold}</style>';

const EVEN_LAYER_THAT_STAYS_VISIBLE = `<div style="position:relative">${WRAPPED_BESIDE_NUMBER}` +
  '<div style="position:absolute;inset:-100px 0 -100px -8px;visibility:visible!important;' +
  'background:rgba(128,128,128,.8)"></div></div>';

const FADED_TAILS_COVERED = HIGHLIGHT_OVER_LINE_ABOVE
  .replace("<b>", '<b style="mask:linear-gradient(#000 75%,rgba(0,0,0,.4) 75%)">')
  .replace("<mark>", '<mark style="position:relative">');

// The section is painted as one layer, so its z-index cannot lift the text above the card.
const CARD_OVER_A_SECTION = '<div style="font:700 64px/1 sans-serif">' +
  '<section style="content-visibility:auto"><b style="position:relative;z-index:1">Crispy</b></section>' +
  '<div style="position:relative;margin-top:-12px;background:#eee"><i>sauces</i></div></div>';

const HIDDEN_TAB_OVER_THE_TEXT = `<div style="position:relative">${WRAPPED_BESIDE_NUMBER}` +
  '<div style="position:absolute;inset:0;content-visibility:hidden">' +
  '<p style="background:gold;height:300px">Tab</p></div></div>';

const MOVED_APART_WHEN_TOUCHED = INLINE_OVERLAP.replace("<span", '<span id="away"') +
  '<script>new MutationObserver(() => { away.style.marginLeft = "40px"; })' +
  '.observe(away, { attributeFilter: ["data-layout-check-text"] });</script>';

const SCALED_DOWN_CHART = '<svg width="300" height="100" viewBox="0 0 3000 1000" ' +
  'style="font:700 160px sans-serif"><text y="200"><tspan x="0">Quarterly</tspan>' +
  '<tspan x="0" dy="60">Bagels</tspan></text></svg>';

const FAR_DOWN_A_SCROLLING_PANEL = '<div style="height:300px;overflow:auto">' +
  `<div style="height:3000px"></div>${HIGHLIGHT_OVER_LINE_ABOVE}</div>`;

function runCheck(body, head) {
  const folder = mkdtempSync(join(tmpdir(), "layout-check-page-"));
  try {
    const file = join(folder, "index.html");
    writeFileSync(file, pageHtml(body, head));
    return spawnSync(process.execPath, [CLI, pathToFileURL(file).href], {
      encoding: "utf8",
      timeout: SPAWN_TIMEOUT_MS,
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a browser that exits at start is reported at once, not after the start wait", () => {
  // Node is no browser: it refuses the browser flags and exits straight away.
  const started = Date.now();
  const run = spawnSync(process.execPath, [CLI, "https://example.com/"], {
    encoding: "utf8",
    timeout: SPAWN_TIMEOUT_MS,
    env: { ...process.env, BROWSER_PATH: process.execPath },
  });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /the browser exited at start/);
  assert.ok(Date.now() - started < 15000, "it waited for the DevTools port anyway");
});

test("a clean two-column page passes at 390 and 1280", { skip: SKIP }, () => {
  const run = runCheck(CLEAN_TWO_COLUMN);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(run.stdout.trim(), "layout check clean at 390, 1280");
});

// Windows logs each failed sign-in as Security event 4625, whose 19th field names the process.
function powershell(script) {
  return spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 60000 });
}

function securityLogSkip() {
  if (SKIP) return SKIP;
  const probe = powershell("Get-WinEvent -LogName Security -MaxEvents 1 -ErrorAction Stop | Out-Null");
  return probe.status === 0 ? false : "this user cannot read the Windows Security log";
}

function failedSignInsSince(since) {
  const query = "Get-WinEvent -ErrorAction SilentlyContinue -FilterHashtable " +
    `@{LogName='Security'; Id=4625; StartTime=[datetime]::Parse('${since.toISOString()}')} ` +
    "| ForEach-Object { $_.Properties[18].Value }";
  return powershell(query).stdout.split(/\r?\n/).filter((name) => /msedge|chrome/i.test(name));
}

// Only Windows has the sign-in check, so the test exists only there.
if (process.platform === "win32") {
  test("a run makes no failed Windows sign-in, which could lock the account",
    { skip: securityLogSkip() }, () => {
      const since = new Date(Date.now() - 1000);
      const run = runCheck(CLEAN_TWO_COLUMN);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.deepEqual(failedSignInsSince(since), []);
    });
}

test("two overlapping text boxes fail as overlap", { skip: SKIP }, () => {
  const run = runCheck(OVERLAPPING_BOXES);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /^390px overlap: .+ and .+$/m);
});

test("code spans in a paragraph where one wraps onto a second line pass", { skip: SKIP }, () => {
  const run = runCheck(WRAPPED_CODE_SPANS);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

const TIGHT_TEXT = {
  "tightly spaced text that wraps under the inline number before it": WRAPPED_BESIDE_NUMBER,
  "the same text in a heading with a background and a border": WRAPPED_IN_PAINTED_HEADING,
  "the same text over an empty backdrop that holds all of it": WRAPPED_OVER_BACKDROP,
  "the same text moved by a script on every frame": MOVED_BY_SCRIPT,
  "the same text under a fixed banner and an ignored sticker": COVERED_ON_PURPOSE,
  "the same text with borders, gradients and other decorations": DECORATED_LETTERS,
  "the same text whose colours change slowly": `<div id="page">${SLOW_COLOURS}${WRAPPED_BESIDE_NUMBER}</div>`,
  "the same text on sections as tall as the screen": TIGHT_HEADING_ON_FULL_SCREENS,
  "the same text under a tab the browser does not paint": HIDDEN_TAB_OVER_THE_TEXT,
  "tightly spaced lines of an SVG text": TIGHT_SVG_LINES,
  "a card pulled up whose background lies behind the letters it meets": CARD_OVER_HEADING,
};

for (const [name, body] of Object.entries(TIGHT_TEXT)) {
  test(`${name} passes`, { skip: SKIP }, () => {
    const run = runCheck(body);
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });
}

test("the same text on a page whose content policy refuses added styles passes", { skip: SKIP }, () => {
  const run = runCheck(WRAPPED_BESIDE_NUMBER.replace(/ style="[^"]*"/, ""), STRICT_POLICY);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

const HIDDEN_TEXT = {
  "a highlight over the line above it": HIGHLIGHT_OVER_LINE_ABOVE,
  "a highlight around an inner element, over the line above it": HIGHLIGHT_AROUND_INNER_ELEMENT,
  "a highlight drawn by a pseudo-element": HIGHLIGHT_BY_PSEUDO_ELEMENT,
  "a highlight drawn by an empty layer": HIGHLIGHT_BY_EMPTY_LAYER,
  "a highlight drawn by the pseudo-element of an empty element": HIGHLIGHT_BY_EMPTY_ELEMENTS_PSEUDO,
  "a highlight drawn by the heading that holds both texts": HIGHLIGHT_ON_THE_HEADING,
  "a bar beside the heading, pulled over its last line": BAR_BESIDE_THE_HEADING,
  "an outline over the line above it": OUTLINE_OVER_LINE_ABOVE,
  "a painted card pulled up on top of the heading before it": CARD_ON_TOP_OF_HEADING,
  "a slightly see-through highlight over the line above it": SEE_THROUGH_HIGHLIGHT,
  "a highlight that no style sheet can hide": HIGHLIGHT_THAT_STAYS_VISIBLE,
  "faint text over other text": FAINT_OVERLAP,
  "a highlight over text that starts past the page's left edge": PAST_THE_LEFT_EDGE,
  "a highlight far down a scrolling panel": FAR_DOWN_A_SCROLLING_PANEL,
  "a label over text in a panel that could scroll it away": LABEL_OVER_A_PANEL,
  "lines longer than the panel that scrolls them": LONG_LINES_IN_A_NARROW_PANEL,
  "lines longer than the body that scrolls them": LONG_LINES_IN_A_SCROLLING_BODY,
  "lines longer than a panel turned on its side": LONG_LINES_IN_A_TURNED_PANEL,
  "a highlight that is drawn after a while": DRAWN_HIGHLIGHT,
  "a highlight that comes and goes": BLINKING_HIGHLIGHT,
  "a highlight that a web component draws after a while": HIGHLIGHT_BY_A_WEB_COMPONENT,
  "lines that their drawing covers after a while": LINES_OF_AN_ANIMATED_DRAWING,
  "a bar the browser paints only once it is near": COVER_NOT_PAINTED_YET,
  "a bar whose decoration the browser paints only once it is near": DECORATION_NOT_PAINTED_YET,
  "text under an even layer that no style sheet can hide": EVEN_LAYER_THAT_STAYS_VISIBLE,
  "a highlight over letters that a mask fades": FADED_TAILS_COVERED,
  "a card over a section the browser paints as one layer": CARD_OVER_A_SECTION,
  "text that a script moves away once the check marks it": MOVED_APART_WHEN_TOUCHED,
  "text over text in a section with inverted colours": INVERTED_OVERLAP,
  "text over text in a section blended with the page": BLENDED_OVERLAP,
  "text over text in a section whose filter paints all of it white": WHITENED_OVERLAP,
  "text over text in a chart drawn smaller than its font size": SCALED_DOWN_CHART,
  "two letters over a long text": LONG_TEXT_COVERED,
  "a highlight over text that a script replaces once the check marks it": REPLACED_WHEN_TOUCHED,
  "text over the end of a rotated label": ROTATED_LABEL_COVERED,
  "text over the end of a vertical label": VERTICAL_LABEL_COVERED,
};

for (const [name, body] of Object.entries(HIDDEN_TEXT)) {
  test(`${name} fails as overlap`, { skip: SKIP }, () => {
    const run = runCheck(body);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /^390px overlap: /m);
  });
}

test("two inline texts that cover each other fail as overlap", { skip: SKIP }, () => {
  const run = runCheck(INLINE_OVERLAP);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /^390px overlap: b and span$/m);
});

test("a 2000 px wide element fails as sideways scroll", { skip: SKIP }, () => {
  const run = runCheck(WIDE_ELEMENT);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /^390px sideways scroll: /m);
});

test("a fixed-width box with one long word fails as overflow", { skip: SKIP }, () => {
  const run = runCheck(LONG_WORD_IN_BOX);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /^390px overflow: /m);
});

test("overlapping boxes with one data-layout-ignore pass", { skip: SKIP }, () => {
  const run = runCheck(OVERLAPPING_BOXES.replace('id="b"', 'id="b" data-layout-ignore'));
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("text inside a faded-out box does not count as overlapping", { skip: SKIP }, () => {
  const faded = OVERLAPPING_BOXES
    .replace('height:80px">Second box text', 'height:80px;opacity:0"><span>Second box text</span>');
  assert.notEqual(faded, OVERLAPPING_BOXES);
  const run = runCheck(faded);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("a rotated chevron poking past its button is not overflowing text", { skip: SKIP }, () => {
  const chevron =
    "<style>button::after{content:'';display:inline-block;width:6px;height:6px;" +
    "margin-left:8px;border-right:2px solid;border-bottom:2px solid;transform:rotate(45deg)}" +
    "button{display:inline-flex;padding:0;border:0}</style><button>Show the files</button>";
  const run = runCheck(chevron);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("a fixed header over content passes", { skip: SKIP }, () => {
  const run = runCheck(FIXED_HEADER_OVER_CONTENT);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

const SIGNAL_SKIP = SKIP || (process.platform === "win32" && "Windows sends no stop signal a run can catch");

async function waitFor(find, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((done) => setTimeout(done, 200));
  }
}

// The newest layout-check profile started at or after `startMs` whose browser is listening.
function profileSince(startMs) {
  const names = readdirSync(tmpdir()).filter((name) => {
    const match = /^layout-check-(\d+)-[A-Za-z0-9]{6}$/.exec(name);
    return match && Number(match[1]) >= startMs;
  });
  const listening = names.map((name) => join(tmpdir(), name))
    .filter((folder) => existsSync(join(folder, "DevToolsActivePort")));
  return listening[0];
}

test("a run stopped by a signal stops its browser and removes its profile", { skip: SIGNAL_SKIP }, async () => {
  // A server that never answers keeps the run waiting for the page to load.
  const server = createServer(() => {});
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const started = Date.now();
  const run = spawn(process.execPath, [CLI, `http://127.0.0.1:${server.address().port}/`], { stdio: "ignore" });
  const exited = new Promise((done) => run.once("exit", (code) => done(code)));
  try {
    const profile = await waitFor(() => profileSince(started), 30000);
    await new Promise((done) => setTimeout(done, 1000));
    run.kill("SIGTERM");
    assert.equal(await exited, 143);
    // A killed process leaves the process list a moment after its kill, not at once; one that
    // outlives the kill is still listed at the deadline.
    const left = () => browserProcesses().filter((p) => usesProfile(p.commandLine, profile));
    await waitFor(() => left().length === 0, 5000).catch(() => undefined);
    assert.deepEqual(left(), []);
    assert.equal(existsSync(profile), false);
  } finally {
    run.kill("SIGKILL");
    server.close();
  }
});
