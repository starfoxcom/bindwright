// What the counter accepts. Kept apart from the request handling so the
// limits read in one place and the tests can import them.

/** The project kinds a user can pick at opt-in. Anything else is refused. */
export const KINDS = Object.freeze([
  "game",
  "business-app",
  "developer-tool",
  "mobile-app",
  "website",
  "mod",
  "desktop-app",
  "data-ml",
  "embedded",
  "research",
  "other",
]);

/** The four PR counts a send carries, in the order the page shows them. */
const PR_COUNTS = Object.freeze(["checked", "caught", "deep", "merged"]);

/**
 * How the PRs of a send ended beyond their review rounds, each 0 when a send leaves it out, so
 * a plugin that does not send them still counts: merged rebuilds of a PR closed at the review
 * rules' hard stop (`rebuilt`), those of them held back by a red round (`rebuiltCaught`) or by
 * STALL_ROUNDS or more (`rebuiltStalled`), and PRs closed unmerged with no fix found
 * (`dropped`) or with no reason left to exist (`retired`).
 */
export const OUTCOME_COUNTS = Object.freeze([
  "rebuilt", "rebuiltCaught", "rebuiltStalled", "dropped", "retired",
]);

/** The counts a send carries, each a whole number from 0 to MAX_PER_SEND. */
export const FIELDS = Object.freeze([...PR_COUNTS, "stalled", ...OUTCOME_COUNTS]);

/** Every count a send carries: FIELDS, plus the red review rounds, which have their own cap. */
const COUNT_FIELDS = [...FIELDS, "rounds"];

/** Upper bound for one field in one send. A send covers the days since the last one. */
export const MAX_PER_SEND = 500;

/** Upper bound for the red review rounds in one send: 500 PRs at a 50-round ceiling each. */
export const MAX_ROUNDS_PER_SEND = MAX_PER_SEND * 50;

/** Red review rounds at which a fixed PR counts as stalled: the page splits fixed PRs there. */
export const STALL_ROUNDS = 3;

/** A project may send again only this long after its last accepted send. */
export const MIN_SEND_GAP_IN_MILLISECONDS = 20 * 60 * 60 * 1000;

/** New project ids accepted per UTC day, across all senders. */
export const MAX_NEW_PROJECTS_PER_DAY = 200;

/** Request bodies above this size are refused before parsing. */
export const MAX_BODY_IN_BYTES = 1024;

/** How many projects `GET /total` lists. */
export const TOP_PROJECTS = 10;

const PROJECT_ID = /^[0-9a-f]{32}$/;
/** The window a send covers: pull requests merged from `from` up to `to`, in epoch milliseconds. */
export const WINDOW = Object.freeze(["from", "to"]);

/** The reviews a send's counts can come from: CI reviews, or local review rounds. */
export const REVIEWS = Object.freeze(["ci", "local"]);

const ALLOWED_KEYS = new Set(["project", "kind", "review", ...COUNT_FIELDS, ...WINDOW]);

/**
 * Checks a parsed send and returns either `{ ok: true, send }` with the
 * clean values or `{ ok: false, reason }`. Unknown keys are refused rather
 * than dropped, so a client that starts sending more data fails loudly.
 *
 * ```js
 * checkSend({ project: "0f…", kind: "game", checked: 3, caught: 1, deep: 0, merged: 2,
 *   stalled: 0, rounds: 1, from: 1793750400000, to: 1793836800000 });
 * ```
 */
export function checkSend(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return refuse("body must be a JSON object");
  }
  const extra = Object.keys(body).find((key) => !ALLOWED_KEYS.has(key));
  if (extra !== undefined) return refuse(`unknown field: ${extra}`);
  if (typeof body.project !== "string" || !PROJECT_ID.test(body.project)) {
    return refuse("project must be 32 lowercase hex characters");
  }
  if (!KINDS.includes(body.kind)) return refuse("kind is not one of the listed kinds");
  const isTime = (value) => Number.isSafeInteger(value) && value >= 0;
  if (!isTime(body.from) || !isTime(body.to) || body.from > body.to) {
    return refuse("from and to must be times in milliseconds, from not after to");
  }
  const review = body.review === undefined ? "ci" : body.review;
  if (!REVIEWS.includes(review)) return refuse('review must be "ci" or "local"');

  const counts = {};
  for (const field of COUNT_FIELDS) {
    const isLeftOut = !(field in body) && OUTCOME_COUNTS.includes(field);
    const value = isLeftOut ? 0 : body[field];
    const limit = field === "rounds" ? MAX_ROUNDS_PER_SEND : MAX_PER_SEND;
    if (!Number.isInteger(value) || value < 0 || value > limit) {
      return refuse(`${field} must be a whole number from 0 to ${limit}`);
    }
    counts[field] = value;
  }
  const contradiction = contradictionOf(counts);
  if (contradiction !== null) return refuse(contradiction);
  const added = [...PR_COUNTS, "dropped", "retired"];
  if (added.every((field) => counts[field] === 0)) return refuse("nothing to add");
  const localChecked = review === "local" ? counts.checked : 0;
  const { project, kind, from, to } = body;
  return { ok: true, send: { project, kind, ...counts, localChecked, from, to } };
}

// The first reason two counts of one send contradict each other, or null when they agree.
function contradictionOf(counts) {
  if (counts.caught > counts.checked || counts.deep > counts.checked) {
    return "caught and deep cannot exceed checked";
  }
  if (counts.stalled > counts.caught) return "stalled cannot exceed caught";
  if (counts.rounds < counts.caught) return "rounds cannot be fewer than caught";
  if (counts.rounds < STALL_ROUNDS * counts.stalled) {
    return `rounds must be at least ${STALL_ROUNDS} for each stalled PR`;
  }
  if (counts.caught === 0 && counts.rounds > 0) return "rounds need a caught PR";
  return rebuildContradictionOf(counts);
}

// The rebuilds are some of the checked PRs, each in the same round bracket as in the counts
// they belong to: one never held back, held back fewer than STALL_ROUNDS times, or stalled.
function rebuildContradictionOf(counts) {
  const { rebuilt, rebuiltCaught, rebuiltStalled } = counts;
  if (rebuiltStalled > rebuiltCaught || rebuiltCaught > rebuilt) {
    return "rebuiltStalled cannot exceed rebuiltCaught, nor rebuiltCaught exceed rebuilt";
  }
  if (rebuilt - rebuiltCaught > counts.checked - counts.caught) {
    return "rebuilds never held back cannot exceed the checked PRs never held back";
  }
  if (rebuiltCaught - rebuiltStalled > counts.caught - counts.stalled) {
    return "rebuilds held back below the stall cannot exceed caught PRs below it";
  }
  if (rebuiltStalled > counts.stalled) return "rebuiltStalled cannot exceed stalled";
  return null;
}

/** The country code Cloudflare derived from the request, or "XX" when unknown. */
export function countryOf(request) {
  const country = request.cf?.country;
  return typeof country === "string" && /^[A-Z]{2}$/.test(country) ? country : "XX";
}

/** The UTC day of a timestamp, as `YYYY-MM-DD`. */
export function dayOf(timeInMilliseconds) {
  return new Date(timeInMilliseconds).toISOString().slice(0, 10);
}

function refuse(reason) {
  return { ok: false, reason };
}

/**
 * How long `GET /total` answers from its saved copy. Only one read per period recomputes
 * the totals, so the scans of the projects table cost the same however often the page loads.
 */
export const TOTALS_MAX_AGE_IN_SECONDS = 300;
