// The in-page half of the layout check (layout-check.mjs). The browser runs these
// functions inside the page as source text, so none may use a binding from this
// module: every constant lives inside the function that reads it.

/** The script the CLI evaluates in each loaded page. It resolves to the page's findings. */
export function pageCheckScript() {
  const parts = [
    runLayoutCheck,
    sidewaysFinding,
    candidates,
    isRendered,
    hasDirectText,
    overflowsItsBox,
    measure,
    lineBoxes,
    isDrawnToSize,
    floats,
    selectorOf,
    overlapFindings,
    overlaps,
    countsByLine,
    blockOf,
    isPlainInline,
    paintsBesideLetters,
    pseudoMayCover,
    layerMayCover,
    rectsMeet,
  ];
  const sources = parts.map((part) => part.toString()).join("\n");
  return `(async () => {\n${sources}\nreturn runLayoutCheck();\n})()`;
}

async function runLayoutCheck() {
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
  findings.push(...overlapFindings(boxes));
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
    lineRects: hasDirectText(el) && isDrawnToSize(el) ? lineBoxes(el) : null,
    // Headers and floating buttons sit over content on purpose, and so does their text.
    floating: floats(el),
    selector: selectorOf(el),
  };
}

// An inline element's box is as tall as its font, which tight line spacing makes taller than the
// line, so it reaches into the lines above and below without covering their text. Such a box counts
// at its line height, and never below the font size, where the letters themselves collide.
function lineBoxes(el) {
  const rects = [...el.getClientRects()];
  const style = getComputedStyle(el);
  const lineHeight = parseFloat(style.lineHeight);
  if (style.display !== "inline" || Number.isNaN(lineHeight)) return rects;
  const paddingPx = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const keptPx = Math.max(lineHeight, parseFloat(style.fontSize));
  return rects.map(({ left, right, top, bottom }) => {
    const trimPx = Math.max(0, bottom - top - paddingPx - keptPx) / 2;
    return { left, right, top: top + trimPx, bottom: bottom - trimPx };
  });
}

// A box can count at its line height only where the page draws it at the size its styles give. A
// rotated, scaled or zoomed box differs from its offset size, and SVG text has none.
function isDrawnToSize(el) {
  if (getComputedStyle(el).writingMode !== "horizontal-tb") return false;
  const box = el.getBoundingClientRect();
  return Math.abs(box.width - el.offsetWidth) <= 1 && Math.abs(box.height - el.offsetHeight) <= 1;
}

function floats(el) {
  for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
    const { position } = getComputedStyle(node);
    if (position === "fixed" || position === "sticky") return true;
  }
  return false;
}

function selectorOf(el) {
  const own = el.id
    ? `${el.localName}#${el.id}`
    : el.localName + [...el.classList].slice(0, 2).map((name) => `.${name}`).join("");
  const owner = el.parentElement?.closest("[id]");
  return owner ? `#${owner.id} ${own}` : own;
}

function overlapFindings(boxes) {
  const findings = [];
  const elements = [...document.querySelectorAll("body *")];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (overlaps(boxes[i], boxes[j], elements)) {
        findings.push({ kind: "overlap", selectors: [boxes[i].selector, boxes[j].selector] });
      }
    }
  }
  return findings;
}

function overlaps(first, second, elements) {
  if (first.floating || second.floating) return false;
  if (first.el.contains(second.el) || second.el.contains(first.el)) return false;
  const meet = (key) => first[key].some((a) => second[key].some((b) => rectsMeet(a, b)));
  if (!meet("rects")) return false;
  return countsByLine(first, second, elements) ? meet("lineRects") : true;
}

// Two texts count at their line height only where the page shows that nothing can be painted over
// their letters: both sit in one block of plain inline text, and nothing else reaches them. In every
// other case the whole boxes count, since the check cannot tell what covers what.
function countsByLine(first, second, elements) {
  if (first.lineRects === null || second.lineRects === null) return false;
  const block = blockOf(first.el);
  if (block !== blockOf(second.el)) return false;
  if (![...block.querySelectorAll("*")].every(isPlainInline)) return false;
  for (let node = block; node; node = node.parentElement) {
    const hasOverline = getComputedStyle(node).textDecorationLine.includes("overline");
    if (hasOverline || pseudoMayCover(node, node === block)) return false;
  }
  return !elements.some((el) => layerMayCover(el, block, [first, second]));
}

/** The closest element around a text that is not inline: the block that lays out its lines. */
function blockOf(el) {
  let node = el;
  while (node.parentElement && getComputedStyle(node).display === "inline") node = node.parentElement;
  return node;
}

function isPlainInline(el) {
  const replacedTags = ["img", "svg", "video", "canvas", "iframe", "object", "embed"];
  const { display, position } = getComputedStyle(el);
  const isInFlow = display === "inline" && position === "static";
  return isInFlow && !replacedTags.includes(el.localName) && !paintsBesideLetters(el) &&
    !pseudoMayCover(el, true);
}

function paintsBesideLetters(el) {
  const style = getComputedStyle(el);
  const color = style.backgroundColor;
  const hasColor = !(color.startsWith("rgba(") && color.endsWith(", 0)")) && !color.endsWith("/ 0)");
  const hasEdge = ["borderTop", "borderRight", "borderBottom", "borderLeft", "outline"].some(
    (edge) => style[`${edge}Style`] !== "none" && parseFloat(style[`${edge}Width`]) > 0,
  );
  const effects = ["backgroundImage", "boxShadow", "textShadow", "filter", "backdropFilter"];
  const hasEffect = effects.some((name) => style[name] !== "none");
  return hasColor || hasEdge || hasEffect || style.textDecorationLine.includes("overline");
}

// The page cannot measure a pseudo-element, so any that exists may cover the text. Two kinds cannot:
// one with a negative z-index, painted before the lines, and one in the flow of another block.
function pseudoMayCover(el, isInTextFlow) {
  return ["::before", "::after"].some((part) => {
    const { content, display, position, zIndex } = getComputedStyle(el, part);
    if (content === "none" || content === "normal" || display === "none") return false;
    return position === "static" ? isInTextFlow : !(parseInt(zIndex, 10) < 0);
  });
}

// An element outside the block that reaches both texts may cover one of them, unless it holds both,
// as a section's backdrop does. A pseudo-element of its own may lie anywhere in its offset parent.
function layerMayCover(el, block, texts) {
  if (el.contains(block) || block.contains(el) || !el.checkVisibility()) return false;
  const isAnchor = getComputedStyle(el).position !== "static";
  if (!isAnchor && el.offsetParent?.contains(block) && pseudoMayCover(el, false)) return true;
  const layer = el.getBoundingClientRect();
  // One pixel: subpixel rounding.
  const holds = (rect) =>
    rect.left >= layer.left - 1 && rect.right <= layer.right + 1 &&
    rect.top >= layer.top - 1 && rect.bottom <= layer.bottom + 1;
  const reachesAll = texts.every((text) => text.rects.some((rect) => rectsMeet(layer, rect)));
  return reachesAll && !texts.every((text) => text.lineRects.every(holds));
}

function rectsMeet(a, b) {
  // Four pixels: subpixel rounding and touching edges are not overlaps.
  const minimumPx = 4;
  const right = Math.min(a.right, b.right);
  const left = Math.max(a.left, b.left);
  const bottom = Math.min(a.bottom, b.bottom);
  const top = Math.max(a.top, b.top);
  return right - left > minimumPx && bottom - top > minimumPx;
}
