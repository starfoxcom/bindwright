// The pixel half of the layout check (layout-check.mjs): whether a text is painted over. An
// inline box is as tall as its font, so on tight lines the boxes of two texts cross while no
// letter covers another. Only the painted page tells the two apart, whatever lies on top.
//
// A text's ink is every pixel that changes when only the colour of its letters does, so borders,
// images and backgrounds never count, and the size of the change says how much of the letter shows.
// Ink is lost when the page shows less than half of what shows with the rest of the page hidden.

/** The attribute that numbers the texts to compare, set by the in-page half. */
export const TEXT_MARK = "data-layout-check-text";
/** The attribute of what covers content on purpose, set by the in-page half and never painted. */
export const FLOAT_MARK = "data-layout-check-float";

const SHEET_NAME = "layoutCheckSheet";
// Lost ink that counts, as a share of a square as tall as the font: about a twentieth of a letter.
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
  for (const animation of document.getAnimations()) {
    // The new colours can start a transition, which the captures need at its end.
    if (animation instanceof CSSTransition) {
      animation.finish();
      continue;
    }
    animation.pause();
    // Setting the time ends the pause at once instead of on the next frame.
    animation.currentTime = animation.currentTime;
  }
  const text = document.querySelector(selector);
  if (!text) return null;
  const box = text.getBoundingClientRect();
  return {
    fontSize: parseFloat(getComputedStyle(text).fontSize),
    area: {
      x: Math.floor(box.left + scrollX), y: Math.floor(box.top + scrollY),
      width: Math.ceil(box.width) + 1, height: Math.ceil(box.height) + 1,
    },
  };
}

// Runs in the page: whether the captures show more lost pixels than `limit`. A bitmap from bytes
// passes a content policy that refuses an image.
async function losesInk(captures, limit) {
  const pixels = [];
  for (const capture of captures) {
    const bytes = Uint8Array.from(atob(capture), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    pixels.push(context.getImageData(0, 0, image.width, image.height).data);
  }
  const [black, white, blackAlone, whiteAlone] = pixels;
  const difference = (a, b, at) =>
    Math.max(...[0, 1, 2].map((channel) => Math.abs(a[at + channel] - b[at + channel])));
  let strongest = 0;
  for (let at = 0; at < black.length; at += 4) {
    strongest = Math.max(strongest, difference(blackAlone, whiteAlone, at));
  }
  let ink = 0;
  let lost = 0;
  for (let at = 0; at < black.length; at += 4) {
    const shown = difference(blackAlone, whiteAlone, at);
    // Past half the strongest the pixel is a letter's body, not its soft edge.
    if (shown <= strongest / 2) continue;
    ink++;
    if (difference(black, white, at) < shown / 2) lost++;
  }
  // A text without ink cannot be told, so the boxes keep their word.
  return ink === 0 || lost > limit;
}

const callOf = (fn, ...args) => `(${fn})(${args.map((arg) => JSON.stringify(arg)).join(", ")})`;

/**
 * The numbers of the marked texts that are painted over, out of `count`. `send` calls the page,
 * whose scripts stand still during the captures, so nothing moves between two of them.
 */
export async function coveredTexts(send, count) {
  const evaluate = async (expression, awaitPromise = false) => {
    const answer = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    if (answer.exceptionDetails) throw new Error(`the pixel check failed: ${answer.exceptionDetails.text}`);
    return answer.result.value;
  };
  const inkOf = async (number) => {
    const mark = `${TEXT_MARK}="${number}"`;
    const captures = [];
    let limit = 0;
    for (const css of inkStyles(mark)) {
      const text = await evaluate(callOf(dressPage, SHEET_NAME, css, `[${mark}]`));
      if (!text) return null;
      limit = LOST_SHARE * text.fontSize ** 2;
      const { data } = await send("Page.captureScreenshot",
        { format: "png", clip: { ...text.area, scale: 1 }, captureBeyondViewport: true });
      captures.push(data);
    }
    return { captures, limit };
  };
  const inks = [];
  await send("Emulation.setScriptExecutionDisabled", { value: true });
  try {
    for (let number = 0; number < count; number++) inks.push(await inkOf(number));
  } finally {
    await send("Emulation.setScriptExecutionDisabled", { value: false });
  }
  const covered = new Set();
  for (const [number, ink] of inks.entries()) {
    // Nor can a text that a script has replaced.
    if (!ink || await evaluate(callOf(losesInk, ink.captures, ink.limit), true)) covered.add(number);
  }
  return covered;
}
