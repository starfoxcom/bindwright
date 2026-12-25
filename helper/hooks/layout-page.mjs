// The in-page half of the layout check (layout-check.mjs). The browser runs these
// functions inside the page as source text, so none may use a binding from this
// module: every constant lives inside the function that reads it.

/**
 * The script the CLI evaluates in each loaded page. It resolves to the page's findings: an
 * overlap with `texts` names two elements by their `textMark` number and stands only when the
 * painted page shows it. What covers content on purpose gets `floatMark`.
 */
export function pageCheckScript(textMark, floatMark) {
  const parts = [
    runLayoutCheck,
    sidewaysFinding,
    candidates,
    isRendered,
    hasDirectText,
    overflowsItsBox,
    measure,
    floats,
    isPinned,
    selectorOf,
    overlapFindings,
    isInlineText,
    fitsItsScrollers,
    crossingsOf,
    crossingOf,
  ];
  const sources = parts.map((part) => part.toString()).join("\n");
  const marks = JSON.stringify([textMark, floatMark]);
  return `(async () => {\n${sources}\nreturn runLayoutCheck(...${marks});\n})()`;
}

async function runLayoutCheck(textMark, floatMark) {
  // Scripts fill in text after the load event (translations, counters), so the page is read
  // once it has stopped changing: 300 ms without a DOM change, 3 s at most.
  await new Promise((done) => {
    let quiet = setTimeout(finish, 300);
    const cap = setTimeout(finish, 3000);
    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(finish, 300);
    });
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    function finish() {
      observer.disconnect();
      clearTimeout(quiet);
      clearTimeout(cap);
      done();
    }
  });
  await document.fonts.ready;
  // Two frames let the layout settle after the fonts swap in, before any box is read.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const findings = [];
  const sideways = sidewaysFinding();
  if (sideways) findings.push(sideways);
  const boxes = candidates().map(measure);
  for (const box of boxes) {
    if (overflowsItsBox(box.el)) findings.push({ kind: "overflow", selectors: [box.selector] });
  }
  const texts = [];
  findings.push(...overlapFindings(boxes, texts));
  texts.forEach((el, number) => el.setAttribute(textMark, number));
  for (const el of document.querySelectorAll("body *")) {
    if (el.matches("[data-layout-ignore]") || isPinned(el)) el.setAttribute(floatMark, "");
  }
  return findings;
}

function sidewaysFinding() {
  const root = document.documentElement;
  if (root.scrollWidth <= root.clientWidth + 1) return null;
  // The outermost box past the viewport is the one to fix; its parent still fits.
  const wide = [...document.querySelectorAll("body *")].find(
    (el) => el.getBoundingClientRect().right > root.clientWidth + 1,
  );
  return { kind: "sideways scroll", selectors: [wide ? selectorOf(wide) : "html"] };
}

function candidates() {
  const mediaTags = ["img", "svg", "video", "canvas", "input", "button", "select", "textarea"];
  return [...document.querySelectorAll("*")].filter((el) => {
    if (el.closest("[data-layout-ignore]")) return false;
    if (!hasDirectText(el) && !mediaTags.includes(el.localName)) return false;
    return isRendered(el);
  });
}

// checkVisibility also reads the ancestors, so text inside a faded-out or hidden box (a
// card of a slideshow that is not on) is not counted as on screen.
function isRendered(el) {
  const box = el.getBoundingClientRect();
  const isVisible = el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  return isVisible && box.width >= 1 && box.height >= 1;
}

function hasDirectText(el) {
  return [...el.childNodes].some(
    (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== "",
  );
}

function overflowsItsBox(el) {
  const style = getComputedStyle(el);
  // Clipping or an ellipsis is a deliberate choice, so the text is not a layout miss.
  const deliberate =
    ["auto", "scroll", "hidden"].includes(style.overflowX) || style.textOverflow === "ellipsis";
  if (style.display === "inline" || deliberate || !hasDirectText(el)) return false;
  // The element's own text against its box: scrollWidth would also count decoration, such as a
  // rotated pseudo-element chevron that pokes a pixel past the edge.
  const box = el.getBoundingClientRect();
  const range = document.createRange();
  return [...el.childNodes].some((node) => {
    if (node.nodeType !== Node.TEXT_NODE || node.textContent.trim() === "") return false;
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    return text.right > box.right + 1 || text.left < box.left - 1;
  });
}

function measure(el) {
  return {
    el,
    // One box per line: a wrapped inline element's bounding box spans every line it sits on,
    // so it would cover the other inline elements on those lines.
    rects: [...el.getClientRects()],
    fontSize: parseFloat(getComputedStyle(el).fontSize),
    // Headers and floating buttons sit over content on purpose, and so does their text.
    floating: floats(el),
    selector: selectorOf(el),
  };
}

function floats(el) {
  for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
    if (isPinned(node)) return true;
  }
  return false;
}

function isPinned(el) {
  return ["fixed", "sticky"].includes(getComputedStyle(el).position);
}

function selectorOf(el) {
  const own = el.id
    ? `${el.localName}#${el.id}`
    : el.localName + [...el.classList].slice(0, 2).map((name) => `.${name}`).join("");
  const owner = el.parentElement?.closest("[id]");
  return owner ? `#${owner.id} ${own}` : own;
}

// Lists the elements of each pair of inline texts in `texts`, whose boxes say too little: they are as
// tall as the font, so tight lines make them cross. A crossing is placed from the first one's box.
function overlapFindings(boxes, texts) {
  const findings = [];
  const numberOf = (el) => (texts.includes(el) ? texts.indexOf(el) : texts.push(el) - 1);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const pair = [boxes[i], boxes[j]];
      const crossings = crossingsOf(...pair);
      if (crossings.length === 0) continue;
      const finding = { kind: "overlap", selectors: pair.map((box) => box.selector) };
      if (pair.every(({ el }) => isInlineText(el) && crossings.every(({ rect }) => fitsItsScrollers(rect, el)))) {
        const { left, top } = pair[0].el.getBoundingClientRect();
        finding.texts = pair.map((box) => numberOf(box.el));
        finding.crossings = crossings.map(({ rect, letterSize, margin }) => ({
          rect: { x: rect.x - left, y: rect.y - top, width: rect.width, height: rect.height },
          letterSize, margin,
        }));
      }
      findings.push(finding);
    }
  }
  return findings;
}

function isInlineText(el) {
  return hasDirectText(el) && getComputedStyle(el).display === "inline";
}

// A panel shows a crossing larger than itself only in parts, so no single picture proves it clear.
function fitsItsScrollers(rect, el) {
  const scrolls = (overflow) => overflow === "auto" || overflow === "scroll";
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (scrolls(overflowX) && rect.width > node.clientWidth) return false;
    if (scrolls(overflowY) && rect.height > node.clientHeight) return false;
  }
  return true;
}

function crossingsOf(first, second) {
  if (first.floating || second.floating) return [];
  if (first.el.contains(second.el) || second.el.contains(first.el)) return [];
  const crossings = [];
  for (const a of first.rects) {
    for (const b of second.rects) {
      const rect = crossingOf(a, b);
      if (!rect) continue;
      // A drawing can paint its text at another size than the font size says.
      const letters = [[a, first], [b, second]].map(([line, { fontSize }]) =>
        Math.min(line.width, line.height, fontSize));
      crossings.push({ rect, letterSize: Math.min(...letters), margin: Math.max(a.height, b.height) });
    }
  }
  return crossings;
}

function crossingOf(a, b) {
  // Four pixels: subpixel rounding and touching edges are not overlaps.
  const minimumPx = 4;
  const right = Math.min(a.right, b.right);
  const left = Math.max(a.left, b.left);
  const bottom = Math.min(a.bottom, b.bottom);
  const top = Math.max(a.top, b.top);
  if (right - left <= minimumPx || bottom - top <= minimumPx) return null;
  return new DOMRect(left, top, right - left, bottom - top);
}
