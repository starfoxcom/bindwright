// The pixel half of the layout check (layout-check.mjs): whether two texts are painted over each
// other. An inline box is as tall as its font, so on tight lines the boxes of two texts cross
// while no letter covers another. Only the painted page tells the two cases apart.
//
// A text's ink is every pixel that changes when only the colour of its letters does, so borders,
// images and backgrounds never count, and the size of the change says how much of the letter shows.
// Ink is lost when the page shows less than half of what shows with the rest of the page hidden.
// Two texts overlap when one loses ink, or when the ink of both lies on the same pixels.

/** The attribute that numbers the texts to compare, set by the in-page half. */
export const TEXT_MARK = "data-layout-check-text";
/** The attribute of what covers content on purpose, set by the in-page half and never painted. */
export const FLOAT_MARK = "data-layout-check-float";

const SHEET_NAME = "layoutCheckSheet";
// Lost or shared ink that counts, as a share of a square as tall as the font: about a twentieth of a letter.
// A share of the whole text would let a cover over two letters of a paragraph through.
const LOST_SHARE = 0.01;

// The page and then the text alone, each with its letters in black and in white, which tell a
// letter on any background. The text alone keeps the page's opacity, so faded text is no loss.
function inkStyles(mark) {
  // The id outranks the page's own !important classes.
  const every = ":is(*, #layout-check)";
  const rest = `${every}:not([${mark}], [${mark}] *)`;
  const float = `:is([${FLOAT_MARK}], [${FLOAT_MARK}] *)${every}`;
  // Text in an SVG takes its colour from `fill`.
  const letters = (colour) => `[${mark}]${every} { fill: ${colour} !important; }
    :is([${mark}], [${mark}] *)${every} { -webkit-text-fill-color: ${colour} !important; }
    :is([${mark}], [${mark}] *, :has([${mark}]))${every} { mix-blend-mode: normal !important; }
    ${float}, ${float}::before, ${float}::after { visibility: hidden !important; }`;
  const alone = `:is(html, body, #layout-check) { background: #fff !important; }
    ${rest}, ${rest}::before, ${rest}::after { visibility: hidden !important; }
    [${mark}]${every} { visibility: visible !important; }
    :is([${mark}], [${mark}] *)${every} { background: none !important; }`;
  return [
    letters("#000"), letters("#fff"), alone + letters("#000"), alone + letters("#fff"),
  ];
}

// Runs in the page: swaps the style sheet of the capture in, and returns the text's area and font
// size, or null when a script has replaced the text. A sheet built in script passes a content
// policy that refuses a style element.
function dressPage(sheetName, css, selector) {
  if (!window[sheetName]) {
    window[sheetName] = new CSSStyleSheet();
    document.adoptedStyleSheets.push(window[sheetName]);
  }
  window[sheetName].replaceSync(css);
  // The new colours can start transitions, which the captures need at their end. An element that
  // takes its colour from another starts its own only once that one's has ended.
  const running = () => document.getAnimations().filter((one) => one instanceof CSSTransition);
  for (let moving = running(); moving.length > 0; moving = running()) {
    for (const transition of moving) transition.finish();
  }
  for (const animation of document.getAnimations()) {
    animation.pause();
    // Setting the time ends the pause at once instead of on the next frame.
    animation.currentTime = animation.currentTime;
  }
  const text = document.querySelector(selector);
  if (!text) return null;
  const box = text.getBoundingClientRect();
  // Nothing past the page's start can be seen, and a capture that begins there comes out shifted.
  const x = Math.max(0, Math.floor(box.left + scrollX));
  const y = Math.max(0, Math.floor(box.top + scrollY));
  return {
    fontSize: parseFloat(getComputedStyle(text).fontSize),
    area: {
      x, y,
      width: Math.max(1, Math.ceil(box.right + scrollX) + 1 - x),
      height: Math.max(1, Math.ceil(box.bottom + scrollY) + 1 - y),
    },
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

// Runs in the page: "blank" for a text that paints nothing, such as one a parent clips away,
// "hidden" when the page shows too little of its letters, "unknown" for one without ink.
async function judgeText({ captures, limit }) {
  const [black, white, blackAlone, whiteAlone] = await Promise.all(captures.map(pixelsOf));
  const empty = { data: new Uint8Array(blackAlone.data.length).fill(255) };
  if (differences(blackAlone, empty).filter((one) => one > 0).length <= limit) return "blank";
  const alone = differences(blackAlone, whiteAlone);
  const letters = letterPixels(alone);
  if (!letters.includes(1)) return "unknown";
  const onPage = differences(black, white);
  const lost = letters.filter((isLetter, pixel) => isLetter && onPage[pixel] < alone[pixel] / 2);
  return lost.length > limit ? "hidden" : "shown";
}

// Runs in the page: whether letters of two texts are painted on the same pixels.
async function lettersMeet(first, second) {
  const [a, b] = await Promise.all([first, second].map(async ({ captures, area }) => {
    const [black, white] = await Promise.all(captures.slice(2).map(pixelsOf));
    return { letters: letterPixels(differences(black, white)), width: black.width, area };
  }));
  const shared = a.letters.filter((isLetter, pixel) => {
    const x = (pixel % a.width) + a.area.x - b.area.x;
    const y = Math.floor(pixel / a.width) + a.area.y - b.area.y;
    return isLetter && x >= 0 && x < b.width && b.letters[y * b.width + x] === 1;
  });
  return shared.length > Math.min(first.limit, second.limit);
}

// Runs in the page: whether a pair of texts overlaps on the painted page. Without a capture, as of
// a text that a script has replaced, the boxes keep their word.
async function pairOverlaps(first, second) {
  if (!first || !second) return true;
  const verdicts = await Promise.all([first, second].map(judgeText));
  if (verdicts.includes("blank")) return false;
  return verdicts.some((verdict) => verdict !== "shown") || lettersMeet(first, second);
}

// Runs in the page: a text further down a scrolling panel is painted only once it is scrolled to.
// The smaller text of a pair lies closest to where the two cross.
function scrollToPair(...selectors) {
  const sizeOf = (el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height;
  const texts = selectors.map((selector) => document.querySelector(selector)).filter(Boolean);
  const [smaller] = texts.sort((a, b) => sizeOf(a) - sizeOf(b));
  smaller?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
}

const PAGE_HELPERS = [pixelsOf, differences, letterPixels, judgeText, lettersMeet].join("\n");
const callOf = (fn, ...args) =>
  `(() => { ${PAGE_HELPERS}
    return (${fn})(${args.map((arg) => JSON.stringify(arg)).join(", ")}); })()`;

/**
 * The findings that stand once the page is painted, out of `findings`, whose `texts` number two
 * marked texts. `send` calls the page, whose scripts stand still during the captures, so nothing
 * moves between two of them.
 */
export async function paintedOverlaps(send, findings) {
  if (!findings.some(({ texts }) => texts)) return findings;
  const evaluate = async (expression) => {
    const answer = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (answer.exceptionDetails) throw new Error(`the pixel check failed: ${answer.exceptionDetails.text}`);
    return answer.result.value;
  };
  const inkOf = async (mark) => {
    const captures = [];
    let text = null;
    for (const css of inkStyles(mark)) {
      text = await evaluate(callOf(dressPage, SHEET_NAME, css, `[${mark}]`));
      if (!text) return null;
      const { data } = await send("Page.captureScreenshot",
        { format: "png", clip: { ...text.area, scale: 1 }, captureBeyondViewport: true });
      captures.push(data);
    }
    return { captures, area: text.area, limit: LOST_SHARE * text.fontSize ** 2 };
  };
  const inkOfPair = async (texts) => {
    const marks = texts.map((number) => `${TEXT_MARK}="${number}"`);
    await evaluate(callOf(scrollToPair, ...marks.map((mark) => `[${mark}]`)));
    return [await inkOf(marks[0]), await inkOf(marks[1])];
  };
  const inks = new Map();
  await send("Emulation.setScriptExecutionDisabled", { value: true });
  try {
    for (const { texts } of findings) if (texts) inks.set(texts, await inkOfPair(texts));
  } finally {
    await send("Emulation.setScriptExecutionDisabled", { value: false });
  }
  const standing = [];
  for (const finding of findings) {
    const pair = inks.get(finding.texts);
    if (!pair || await evaluate(callOf(pairOverlaps, ...pair))) standing.push(finding);
  }
  return standing;
}
