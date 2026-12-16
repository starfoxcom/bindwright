// Anonymous counts from the projects whose owners chose to share them, read from the
// counter (counter/ in the repo) for the evidence section. Each project shows as its kind only, numbered when
// a kind repeats. `shared` resolves to null while the counter is down, slow or empty.
import { t } from "./i18n/index.js";

const COUNTER = "https://bindwright-counter.starfoxcom.workers.dev/total";
const TIMEOUT_MS = 3000;
const KINDS = [
  "game", "business-app", "developer-tool", "mobile-app", "website",
  "mod", "desktop-app", "data-ml", "embedded", "research", "other",
];

// A preview may read sample totals with ?counter=<url>: any address on a local server,
// otherwise only a file from the page's own site, so a link cannot point the page elsewhere.
function counterUrl() {
  const override = new URLSearchParams(location.search).get("counter");
  if (!override) return COUNTER;
  const url = new URL(override, location.href);
  const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
  return isLocal || url.origin === location.origin ? url.href : COUNTER;
}

const isCount = (value) => Number.isInteger(value) && value >= 0;
// The counts an older counter does not send yet: read as 0 when missing.
const OUTCOMES = ["rebuilt", "rebuiltCaught", "rebuiltStalled", "dropped", "retired"];
const withOutcomes = (p) => ({
  ...p, ...Object.fromEntries(OUTCOMES.map((key) => [key, p[key] === undefined ? 0 : p[key]])),
});
// The rebuilds sit inside the checked PRs, each in the round bracket it took.
const isConsistent = (p) => OUTCOMES.every((key) => isCount(p[key]))
  && p.rebuiltStalled <= p.rebuiltCaught && p.rebuiltCaught <= p.rebuilt
  && p.rebuilt - p.rebuiltCaught <= p.checked - p.caught
  && p.rebuiltCaught - p.rebuiltStalled <= p.caught - p.stalled && p.rebuiltStalled <= p.stalled;

// The checked PRs counted from local review rounds: 0 from an older counter that does not send it.
const localOf = (p) => (p.localChecked === undefined ? 0 : p.localChecked);
const hasLocalCount = (p) => isCount(localOf(p)) && localOf(p) <= p.checked;
// "local" when every checked PR came from local review rounds, "partly" when some did, else null.
function reviewOf(p) {
  if (localOf(p) === 0) return null;
  return localOf(p) === p.checked ? "local" : "partly";
}

// The counter's answer, or null when it is not the shape the chart draws.
function validated(total) {
  const fields = ["projects", "checked", "caught", "deep", "merged", "stalled", "rounds"];
  if (!total || !fields.every((field) => isCount(total[field])) || !Array.isArray(total.top)) return null;
  const top = total.top.filter((p) => KINDS.includes(p?.kind) && isCount(p.checked) && p.checked > 0
    && isCount(p.merged) && p.merged >= p.checked && isCount(p.caught) && p.caught <= p.checked
    && isCount(p.stalled) && p.stalled <= p.caught && hasLocalCount(p))
    .map(withOutcomes).filter(isConsistent);
  return { ...total, top };
}

// "Game project", or "Game project 1", "Game project 2" when the kind repeats.
function labelled(top) {
  const totals = {};
  for (const project of top) totals[project.kind] = (totals[project.kind] ?? 0) + 1;
  const seen = {};
  return top.map((project) => {
    seen[project.kind] = (seen[project.kind] ?? 0) + 1;
    const name = t(`evidence.kind.${project.kind}`);
    const label = totals[project.kind] > 1 ? `${name} ${seen[project.kind]}` : name;
    const { merged, checked, caught, stalled } = project;
    const { rebuilt, rebuiltCaught, rebuiltStalled, dropped, retired } = project;
    return {
      label, review: reviewOf(project), merged, checked, caught, stalled, rebuilt, rebuiltCaught,
      rebuiltStalled, dropped, retired,
    };
  });
}

async function load() {
  const response = await fetch(counterUrl(), { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return null;
  const total = validated(await response.json());
  if (!total || total.projects === 0 || total.top.length === 0) return null;
  const { projects, checked, caught, deep, merged, stalled, rounds } = total;
  const outcomes = withOutcomes(total);
  if (!isConsistent(outcomes)) return null;
  const { rebuilt, rebuiltCaught, rebuiltStalled, dropped, retired } = outcomes;
  return {
    projects, checked, caught, deep, merged, stalled, rounds, rebuilt, rebuiltCaught, rebuiltStalled,
    dropped, retired, rows: labelled(total.top),
  };
}

/**
 * The shared totals and top rows, `{ projects, checked, caught, deep, merged, stalled, rounds,
 * rebuilt, rebuiltCaught, rebuiltStalled, dropped, retired, rows }`, or null. Each row is
 * `{ label, review, merged, checked, caught, stalled, rebuilt, rebuiltCaught, rebuiltStalled,
 * dropped, retired }`, for bars.js; `review` is "local", "partly" or null (see `reviewOf`).
 */
export const shared = load().catch(() => null);
