// The pixel half of the layout check (layout-check.mjs): whether two texts are painted over each
// other. An inline box is as tall as its font, so on tight lines the boxes of two texts cross
// while no letter covers another. Only the painted page tells the two cases apart.
//
// A text's ink is every pixel that changes when only the colour of its letters does, so borders,
// images and backgrounds never count, and the size of the change says how much of the letter shows.
// Ink is lost when the page shows less than half of what shows with the rest of the page hidden.
// Two texts overlap when one loses ink, or when the ink of both lies on the same pixels. A pair is
// cleared only when both show their letters at every place where its boxes cross. A text that shows
// none there or is cut off proves nothing, and neither do captures of a page that can still change
// or that shows more than it should, so there the boxes count.
// On the page itself only the letters change colour, what floats is hidden and animations stop:
// any other change, such as a scroll, could part a text from its cover or lift it above it.

/** The attribute that numbers the texts to compare, set by the in-page half. */
export const TEXT_MARK = "data-layout-check-text";
/** The attribute of what covers content on purpose, set by the in-page half and never painted. */
export const FLOAT_MARK = "data-layout-check-float";

const SHEET_NAME = "layoutCheckSheet";
// Lost or shared ink that counts, as a share of a square as tall as the font: about a twentieth
// of a letter. A share of the whole text would let a cover over two letters of a paragraph through.
const LOST_SHARE = 0.01;

// The id outranks the page's own !important classes.
const EVERY = ":is(*, #layout-check)";
const hide = (elements) =>
  `${elements}, ${elements}::before, ${elements}::after { visibility: hidden !important; }`;
const PLAIN_PAGE = ":is(html, body, #layout-check) { background: #808080 !important; }";
const EMPTY_PAGE = PLAIN_PAGE + hide(EVERY);

// The page and then the text alone, each with its letters in black and in white, which tell a
// letter on any background. The text alone keeps the page's opacity, so faded text is no loss, and
// stands on plain grey, so nothing behind it changes how much of it shows.
function inkStyles(mark) {
  // Text in an SVG takes its colour from `fill`.
  const letters = (colour) => `[${mark}]${EVERY} { fill: ${colour} !important; }
    :is([${mark}], [${mark}] *)${EVERY} { -webkit-text-fill-color: ${colour} !important; }
    ${hide(`:is([${FLOAT_MARK}], [${FLOAT_MARK}] *)${EVERY}`)}`;
  const alone = `${PLAIN_PAGE} ${hide(`${EVERY}:not([${mark}], [${mark}] *)`)}
    [${mark}]${EVERY} { visibility: visible !important; }
    ${["", "::before", "::after"].map((part) => `:is([${mark}], [${mark}] *)${EVERY}${part}`)}
      { background: none !important; }`;
  return [
    letters("#000"), letters("#fff"), alone + letters("#000"), alone + letters("#fff"),
  ];
}

// Runs in the page: swaps the style sheet of the capture in. A sheet built in script passes a
// content policy that refuses a style element.
function dressPage(sheetName, css) {
  if (!window[sheetName]) {
    window[sheetName] = new CSSStyleSheet();
    document.adoptedStyleSheets.push(window[sheetName]);
  }
  window[sheetName].replaceSync(css);
  // An animation with an end is taken to it, which is what a reader is left with. That covers the
  // transitions the style sheet starts, where an element that takes its colour from another starts
  // its own only once that one's has ended.
  const running = () => document.getAnimations().filter(({ effect, playbackRate, playState }) =>
    playState === "running" && playbackRate !== 0 &&
    Number.isFinite(effect.getComputedTiming().endTime));
  for (let ending = running(); ending.length > 0; ending = running()) {
    for (const animation of ending) animation.finish();
  }
}

// Runs in the page: whether it can still paint something else: an animation in a style sheet, a script
// or an SVG that has not come to its end, or a section the browser may paint only once it is near.
function canStillChange() {
  return document.getAnimations().some((animation) => animation.playState !== "finished") ||
    document.querySelector("animate, animateMotion, animateTransform, set") !== null ||
    [...document.querySelectorAll("*")]
      .some((el) => getComputedStyle(el).contentVisibility === "auto");
}

// Runs in the page: whether the style sheet of the empty page hides everything. A page's own
// !important can keep a layer visible, which would then weaken a text alone as much as on the page.
function isEverythingHidden() {
  return [...document.querySelectorAll("*")].every((el) =>
    [null, "::before", "::after"].every((part) =>
      getComputedStyle(el, part).visibility !== "visible"));
}

// Runs in the page: whether nothing that scrolls or clips cuts off a part of either text. The
// browser itself knows this for turned panels and scaled drawings alike.
async function areShownWhole(selectors) {
  const texts = selectors.map((selector) => document.querySelector(selector));
  if (texts.includes(null)) return false;
  const entries = await Promise.all(texts.map((text) => new Promise((resolve) => {
    // The margin takes in what lies outside the window, which cuts nothing off.
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry);
    }, { rootMargin: "1000000px" });
    observer.observe(text);
  })));
  return entries.every(({ boundingClientRect: whole, intersectionRect: shown }) =>
    ["left", "top", "right", "bottom"].every((edge) => Math.abs(whole[edge] - shown[edge]) <= 1));
}

// Runs in the page: the part of the page to capture around a crossing, which is placed from the
// first text's box. Null when a script has replaced a text or moved one away from the other, or
// when the page can still change.
function frameCrossing(selectors, { rect, apart, margin }) {
  const texts = selectors.map((selector) => document.querySelector(selector));
  if (texts.includes(null)) return null;
  const [box, other] = texts.map((text) => text.getBoundingClientRect());
  const moved = Math.max(
    Math.abs(other.left - box.left - apart.x), Math.abs(other.top - box.top - apart.y));
  const place = new DOMRect(box.left + rect.x, box.top + rect.y, rect.width, rect.height);
  if (moved > 1 || canStillChange()) return null;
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

// Runs in the page: where a text's letters are, and whether it has any there and the page shows
// them all.
async function readText(empty, captures, limit) {
  const [black, white, blackAlone, whiteAlone] = await Promise.all(captures.map(pixelsOf));
  const [darker, lighter] = [blackAlone, whiteAlone].map((alone) => differences(alone, empty));
  // Half of what the letters change at least on any background. The browser draws the soft edges of
  // white letters wider than those of black ones, so the weaker of the two counts. What looks the
  // same in both captures, such as a border, is no letter.
  const strength = differences(blackAlone, whiteAlone).map((change, pixel) =>
    Math.min(change / 2, darker[pixel], lighter[pixel]));
  // Below an eighth of full contrast there is no letter a reader could make out.
  const letters = strength.map((one) => (one >= 16 ? 1 : 0));
  const onPage = differences(black, white);
  const lost = letters.filter((isLetter, pixel) => isLetter && onPage[pixel] < strength[pixel]);
  return { letters, isIntact: letters.includes(1) && lost.length <= limit };
}

// Runs in the page: whether the captures leave the overlap of two texts standing.
async function overlapStands(emptyPage, first, second, limit) {
  const empty = await pixelsOf(emptyPage);
  // Any other colour than the sheet's grey comes from a layer that the sheet does not reach.
  const isGrey = (value, at) => at % 4 === 3 || Math.abs(value - 128) <= 1;
  if (!empty.data.every(isGrey)) return true;
  const [a, b] = await Promise.all(
    [first, second].map((captures) => readText(empty, captures, limit)));
  if (!a.isIntact || !b.isIntact) return true;
  return a.letters.filter((isLetter, pixel) => isLetter && b.letters[pixel]).length > limit;
}

const PAGE_HELPERS = [pixelsOf, differences, readText, canStillChange].join("\n");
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

// Whether a part of the page is a web component. Style sheets, animations and visibility inside one
// are out of reach from the page.
async function hasWebComponents(send) {
  const { documents, strings } = await send("DOMSnapshot.captureSnapshot", { computedStyles: [] });
  return documents.some(({ nodes }) =>
    nodes.shadowRootType?.value.some((type) => strings[type] !== "user-agent"));
}

// The capture of the empty page and the four of each of two texts at one crossing, or null when
// they could not prove it clear.
async function captureCrossing(send, marks, selectors, crossing) {
  await evaluate(send, callOf(dressPage, SHEET_NAME, EMPTY_PAGE));
  if (!await evaluate(send, callOf(isEverythingHidden))) return null;
  const captures = [];
  for (const css of [EMPTY_PAGE, ...marks.flatMap(inkStyles)]) {
    await evaluate(send, callOf(dressPage, SHEET_NAME, css));
    const area = await evaluate(send, callOf(frameCrossing, selectors, crossing));
    if (!area) return null;
    const { data } = await send("Page.captureScreenshot",
      { format: "png", clip: { ...area, scale: 1 }, captureBeyondViewport: true });
    captures.push(data);
  }
  return [captures[0], captures.slice(1, 5), captures.slice(5)];
}

async function crossingStands(send, texts, crossing) {
  const marks = texts.map((number) => `${TEXT_MARK}="${number}"`);
  const selectors = marks.map((mark) => `[${mark}]`);
  // Animations end before the question, which the browser answers only while scripts run.
  await evaluate(send, callOf(dressPage, SHEET_NAME, ""));
  if (!await evaluate(send, callOf(areShownWhole, selectors))) return true;
  let captured;
  // Scripts stand still during the captures, so nothing moves between two of them.
  await send("Emulation.setScriptExecutionDisabled", { value: true });
  try {
    captured = await captureCrossing(send, marks, selectors, crossing);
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
  const isComparable = findings.some(({ texts }) => texts) && !await hasWebComponents(send);
  if (!isComparable) return findings;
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
