// The pixel half of the layout check (layout-check.mjs): whether two texts are painted over each
// other. An inline box is as tall as its font, so on tight lines the boxes of two texts cross
// while no letter covers another. Only the painted page tells the two cases apart.
//
// A text's ink is every pixel that changes when only the colour of its letters does, so borders,
// images and backgrounds never count, and the size of the change says how much of the letter shows.
// Ink is lost when the page shows less than half of what shows with the rest of the page hidden.
// Two texts overlap when one loses ink, or when the ink of both lies on the same pixels. A pair is
// cleared only on that proof, at every place where its boxes cross; without it the boxes count.
// On the page itself only the letters change colour and what floats is hidden: any other change,
// such as a scroll, could part a text from its cover or lift it above it.

/** The attribute that numbers the texts to compare, set by the in-page half. */
export const TEXT_MARK = "data-layout-check-text";
/** The attribute of what covers content on purpose, set by the in-page half and never painted. */
export const FLOAT_MARK = "data-layout-check-float";

const SHEET_NAME = "layoutCheckSheet";
// Lost or shared ink that counts, as a share of a square as tall as the font: about a twentieth
// of a letter. A share of the whole text would let a cover over two letters of a paragraph through.
const LOST_SHARE = 0.01;

// The page and then the text alone, each with its letters in black and in white, which tell a
// letter on any background. The text alone keeps the page's opacity, so faded text is no loss, and
// stands on grey, so letters that a filter turns black or white still show.
function inkStyles(mark) {
  // The id outranks the page's own !important classes.
  const every = ":is(*, #layout-check)";
  const rest = `${every}:not([${mark}], [${mark}] *)`;
  const float = `:is([${FLOAT_MARK}], [${FLOAT_MARK}] *)${every}`;
  // Text in an SVG takes its colour from `fill`.
  const letters = (colour) => `[${mark}]${every} { fill: ${colour} !important; }
    :is([${mark}], [${mark}] *)${every} { -webkit-text-fill-color: ${colour} !important; }
    ${float}, ${float}::before, ${float}::after { visibility: hidden !important; }`;
  const alone = `:is(html, body, #layout-check) { background: #808080 !important; }
    ${rest}, ${rest}::before, ${rest}::after { visibility: hidden !important; }
    [${mark}]${every} { visibility: visible !important; }
    :is([${mark}], [${mark}] *)${every} { background: none !important; }`;
  return [
    letters("#000"), letters("#fff"), alone + letters("#000"), alone + letters("#fff"),
  ];
}

// Runs in the page: swaps the style sheet of the capture in and holds every animation still. A
// sheet built in script passes a content policy that refuses a style element.
function dressPage(sheetName, css) {
  if (!window[sheetName]) {
    window[sheetName] = new CSSStyleSheet();
    document.adoptedStyleSheets.push(window[sheetName]);
  }
  window[sheetName].replaceSync(css);
  // The style sheet can start transitions, which the captures need at their end. An element that
  // takes its colour from another starts its own only once that one's has ended.
  const running = () => document.getAnimations().filter((one) =>
    /fill|visibility|background/.test(one.transitionProperty) && one.playState !== "finished");
  for (let moving = running(); moving.length > 0; moving = running()) {
    for (const transition of moving) transition.finish();
  }
  for (const animation of document.getAnimations()) {
    animation.pause();
    // Setting the time ends the pause at once instead of on the next frame.
    animation.currentTime = animation.currentTime;
  }
}

// Runs in the page: whether each panel that scrolls the text shows all of the place. A panel that
// is turned or resized, by itself or by what holds it, has no plain edges to compare with.
function panelsShow(place, text) {
  // Until the root sets an overflow of its own, the window scrolls what the body would.
  const root = document.documentElement;
  const windowScrolls = getComputedStyle(root).overflow === "visible" ? [root, document.body] : [root];
  const turns = ["transform", "rotate", "scale", "offsetPath"];
  let isInPanel = false;
  for (let node = text.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!windowScrolls.includes(node) && /auto|scroll/.test(style.overflow)) {
      isInPanel = true;
      const box = node.getBoundingClientRect();
      const left = box.left + node.clientLeft;
      const top = box.top + node.clientTop;
      const isInside = place.left >= left && place.right <= left + node.clientWidth &&
        place.top >= top && place.bottom <= top + node.clientHeight;
      if (!isInside) return false;
    }
    const isPlain = turns.every((name) => style[name] === "none") && node.currentCSSZoom === 1;
    if (isInPanel && !isPlain) return false;
  }
  return true;
}

// Runs in the page: the part of the page to capture around a crossing, which is placed from the
// first text's box. Null when a script has replaced a text or moved one away from the other, when
// a panel hides part of the crossing, or when the browser skips painting a text out of view.
function frameCrossing(selectors, { rect, apart, margin }) {
  const texts = selectors.map((selector) => document.querySelector(selector));
  if (texts.includes(null)) return null;
  const [box, other] = texts.map((text) => text.getBoundingClientRect());
  const moved = Math.max(
    Math.abs(other.left - box.left - apart.x), Math.abs(other.top - box.top - apart.y));
  const place = new DOMRect(box.left + rect.x, box.top + rect.y, rect.width, rect.height);
  const isPaintedWhole = (text) =>
    text.checkVisibility({ contentVisibilityAuto: true }) && panelsShow(place, text);
  if (moved > 1 || !texts.every(isPaintedWhole)) return null;
  // The margin takes in an outline or a layer that covers letters just past the crossing.
  const left = place.left + scrollX - margin;
  const top = place.top + scrollY - margin;
  // A capture that begins before the page does comes out shifted.
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  return {
    x, y,
    width: Math.max(1, Math.ceil(left + rect.width + 2 * margin) - x),
    height: Math.max(1, Math.ceil(top + rect.height + 2 * margin) - y),
  };
}

// Runs in the page: a capture's pixels. A bitmap from bytes passes a content policy that refuses
// an image.
async function pixelsOf(capture) {
  const bytes = Uint8Array.from(atob(capture), (letter) => letter.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height);
}

// Runs in the page: how far each pixel of two captures differs, in its strongest channel.
function differences(first, second) {
  return Uint8Array.from({ length: first.data.length / 4 }, (_, pixel) =>
    Math.max(...[0, 1, 2].map((channel) =>
      Math.abs(first.data[pixel * 4 + channel] - second.data[pixel * 4 + channel]))));
}

// Runs in the page: which pixels are a letter's body and not its soft edge, past half the
// strongest.
function letterPixels(shown) {
  const strongest = shown.reduce((most, one) => Math.max(most, one), 0);
  return shown.map((one) => (one > strongest / 2 ? 1 : 0));
}

// Runs in the page: where a text's letters are and what became of them: "blank" where it paints
// nothing, "hidden" when the page shows too little of them, "unknown" for a text without ink.
async function judgeText(captures, limit) {
  const [black, white, blackAlone, whiteAlone] = await Promise.all(captures.map(pixelsOf));
  const grey = { data: new Uint8Array(blackAlone.data.length).fill(128) };
  const isPainted = (capture) =>
    differences(capture, grey).filter((one) => one > 1).length > limit;
  if (!isPainted(blackAlone) && !isPainted(whiteAlone)) return { verdict: "blank" };
  const alone = differences(blackAlone, whiteAlone);
  const letters = letterPixels(alone);
  if (!letters.includes(1)) return { verdict: "unknown" };
  const onPage = differences(black, white);
  const lost = letters.filter((isLetter, pixel) => isLetter && onPage[pixel] < alone[pixel] / 2);
  return { verdict: lost.length > limit ? "hidden" : "shown", letters };
}

// Runs in the page: whether the captures leave the overlap of two texts standing.
async function overlapStands(first, second, limit) {
  const [a, b] = await Promise.all([first, second].map((captures) => judgeText(captures, limit)));
  const verdicts = [a.verdict, b.verdict];
  if (verdicts.includes("hidden") || verdicts.includes("unknown")) return true;
  if (verdicts.includes("blank")) return false;
  return a.letters.filter((isLetter, pixel) => isLetter && b.letters[pixel]).length > limit;
}

const PAGE_HELPERS = [pixelsOf, differences, letterPixels, judgeText, panelsShow].join("\n");
const callOf = (fn, ...args) =>
  `(() => { ${PAGE_HELPERS}
    return (${fn})(${args.map((arg) => JSON.stringify(arg)).join(", ")}); })()`;

async function evaluate(send, expression) {
  const answer = await send("Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true });
  if (answer.exceptionDetails) {
    throw new Error(`the pixel check failed: ${answer.exceptionDetails.text}`);
  }
  return answer.result.value;
}

// The four captures of each of two texts at one crossing, or null when they cannot show all of it.
async function captureCrossing(send, marks, crossing) {
  const selectors = marks.map((mark) => `[${mark}]`);
  const captures = [];
  for (const css of marks.flatMap(inkStyles)) {
    await evaluate(send, callOf(dressPage, SHEET_NAME, css));
    const area = await evaluate(send, callOf(frameCrossing, selectors, crossing));
    if (!area) return null;
    const { data } = await send("Page.captureScreenshot",
      { format: "png", clip: { ...area, scale: 1 }, captureBeyondViewport: true });
    captures.push(data);
  }
  return [captures.slice(0, 4), captures.slice(4)];
}

async function crossingStands(send, texts, crossing) {
  const marks = texts.map((number) => `${TEXT_MARK}="${number}"`);
  let captured;
  // Scripts stand still during the captures, so nothing moves between two of them.
  await send("Emulation.setScriptExecutionDisabled", { value: true });
  try {
    captured = await captureCrossing(send, marks, crossing);
  } finally {
    await send("Emulation.setScriptExecutionDisabled", { value: false });
  }
  if (!captured) return true;
  const limit = LOST_SHARE * crossing.letterSize ** 2;
  return evaluate(send, callOf(overlapStands, ...captured, limit));
}

/**
 * The findings that stand once the page is painted, out of `findings`. One with `texts` stands
 * when the two marked texts overlap in one of its `crossings`. `send` calls the page.
 */
export async function paintedOverlaps(send, findings) {
  const standing = [];
  for (const finding of findings) {
    let stands = !finding.texts;
    for (const crossing of finding.crossings ?? []) {
      stands ||= await crossingStands(send, finding.texts, crossing);
    }
    if (stands) standing.push(finding);
  }
  return standing;
}
