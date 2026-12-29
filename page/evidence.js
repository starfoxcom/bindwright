// The evidence section's counts, all from the projects whose owners chose to share them:
// the totals and a bar per project, as long as its merged pull requests and split into the
// ones that skipped the review and how many review rounds the rest took. The counts stay
// hidden until the counter answers with at least one project.
import { t } from "./i18n/index.js";
import { shared } from "./community.js";
import { PARTS, el, projectRow, sizeOf } from "./bars.js";

const counts = document.getElementById("evidence-counts");
const note = document.getElementById("evidence-note");
const detail = document.getElementById("evidence-detail");
const stats = counts.querySelector(".stats");
const chart = document.getElementById("projects");
const legend = document.getElementById("legend");

function legendItem(part) {
  const item = el("li", "legend-item");
  item.append(el("i", `swatch ${part.cls}`), t(part.key));
  return item;
}

// The big numbers: merged, then each part of the bars, counted the same way (bars.js).
const TOTAL_NAMES = ["skipped", "firstTry", "fixed", "stalled", "rebuilt", "rebuiltStalled", "dropped", "retired"];
function totalsOf(total) {
  const parts = PARTS.map((part, index) => [TOTAL_NAMES[index], part.count(total)]);
  return { merged: total.merged, ...Object.fromEntries(parts) };
}

function show(total) {
  for (const [name, value] of Object.entries(totalsOf(total))) {
    stats.querySelector(`[data-total="${name}"]`).textContent = String(value);
  }
  note.textContent = t("evidence.note", { count: total.projects });
  detail.textContent = t("evidence.detail", {
    checked: total.checked,
    held: total.caught,
    rounds: total.caught > 0 ? (total.rounds / total.caught).toFixed(1) : "0",
    deep: total.deep,
  });
  const largest = Math.max(...total.rows.map(sizeOf));
  chart.replaceChildren(...total.rows.map((row) => projectRow(row, largest)));
  legend.replaceChildren(...PARTS.map(legendItem));
  counts.hidden = false;
}

shared.then((total) => total && show(total)).catch(() => {});
