// The pixel half of the layout check (layout-check.mjs): whether a text is painted over. An
// inline box is as tall as its font, so on tight lines the boxes of two texts cross while no
// letter covers another. Only the painted page tells the two apart, whatever lies on top.
//
// A text's full ink is what its letters paint with everything else hidden; its visible ink is
// what changes on the page when its letters go away. Ink that is painted but not visible is lost.

/** The attribute that numbers the texts to compare, set by the in-page half. */
export const TEXT_MARK = "data-layout-check-text";

const SHEET_NAME = "layoutCheckSheet";
// A share of a text's ink: letters that only touch lose none, two crossing letters about 3%.
const LOST_SHARE = 0.01;

// `bare` hides the letters of the text under test, `solo` everything else.
function inkStyles(mark) {
  const text = `[${mark}], [${mark}] *`;
  const hidden = "{ -webkit-text-fill-color: transparent !important; text-shadow: none !important;" +
    " text-decoration-color: transparent !important; }";
  return {
    page: "",
    bare: `${text} ${hidden}`,
    solo: `html, body { background: #fff !important; }
      *, *::before, *::after { visibility: hidden !important; }
      ${text} { visibility: visible !important; background: none !important; opacity: 1 !important;
        -webkit-text-fill-color: #000 !important; text-shadow: none !important; }`,
    blank: `html, body { background: #fff !important; }
      *, *::before, *::after { visibility: hidden !important; }`,
  };
}

// Runs in the page: swaps the style sheet of the capture in, and returns the text's area. A sheet
// built in script passes a content policy that refuses a style element.
function dressPage(sheetName, css, selector) {
  if (!window[sheetName]) {
    window[sheetName] = new CSSStyleSheet();
    document.adoptedStyleSheets.push(window[sheetName]);
  }
  window[sheetName].replaceSync(`*, *::before, *::after { animation-play-state: paused !important;
    transition: none !important; } ${css}`);
  const box = document.querySelector(selector).getBoundingClientRect();
  return {
    x: Math.floor(box.left + scrollX), y: Math.floor(box.top + scrollY),
    width: Math.ceil(box.width) + 1, height: Math.ceil(box.height) + 1,
  };
}

// Runs in the page: the share of lost ink. A bitmap from bytes passes a content policy that refuses
// an image.
async function lostShare(captures) {
  const pixels = [];
  for (const capture of captures) {
    const bytes = Uint8Array.from(atob(capture), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    pixels.push(context.getImageData(0, 0, image.width, image.height).data);
  }
  const [page, bare, solo, blank] = pixels;
  const difference = (a, b, at) =>
    Math.max(...[0, 1, 2].map((channel) => Math.abs(a[at + channel] - b[at + channel])));
  let ink = 0;
  let lost = 0;
  for (let at = 0; at < solo.length; at += 4) {
    // Past half black the pixel is a letter's body, not its soft edge.
    if (difference(solo, blank, at) <= 128) continue;
    ink++;
    if (difference(page, bare, at) < 16) lost++;
  }
  // A text without ink cannot be told, so the boxes keep their word.
  return ink === 0 ? 1 : lost / ink;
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
  const capturesOf = async (number) => {
    const mark = `${TEXT_MARK}="${number}"`;
    const captures = [];
    for (const css of Object.values(inkStyles(mark))) {
      const area = await evaluate(callOf(dressPage, SHEET_NAME, css, `[${mark}]`));
      const { data } = await send("Page.captureScreenshot",
        { format: "png", clip: { ...area, scale: 1 }, captureBeyondViewport: true });
      captures.push(data);
    }
    return captures;
  };
  const texts = [];
  await send("Emulation.setScriptExecutionDisabled", { value: true });
  try {
    for (let number = 0; number < count; number++) texts.push(await capturesOf(number));
  } finally {
    await send("Emulation.setScriptExecutionDisabled", { value: false });
  }
  const covered = new Set();
  for (const [number, captures] of texts.entries()) {
    if ((await evaluate(callOf(lostShare, captures), true)) > LOST_SHARE) covered.add(number);
  }
  return covered;
}
