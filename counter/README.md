# Review counter

A Cloudflare Worker that adds up anonymous review counts from users who opted in, so the page's evidence section can show more than the maintainer's own projects.

Live at `https://bindwright-counter.starfoxcom.workers.dev`.

| Call | Takes | Returns |
|---|---|---|
| `POST /increment` | `{project, kind, checked, caught, deep, merged, stalled, rounds, from, to}` as JSON, plus `review`: `"local"` when the counts come from local review rounds, `"ci"` (the default) when it is left out, and any of `rebuilt`, `rebuiltCaught`, `rebuiltStalled`, `dropped` and `retired` (0 when left out): `from` and `to` are the window of merges the counts cover, in epoch milliseconds | `{"ok": true}`; 409 with `coveredTo` when the window starts before the end of one already counted; or an error with 400, 413 or 429 |
| `GET /total` | nothing | the sums of each count, the project count, projects per country and the top 10 projects by `checked`, each as its kind and counts |

`stalled` counts the PRs held back by 3 or more red review rounds, and `rounds` the red review rounds summed over all checked PRs. `rebuilt` counts the merged PRs that rebuilt one closed at the review rules' hard stop, `rebuiltCaught` those of them held back by a red round and `rebuiltStalled` those held back 3 or more times; `dropped` counts PRs closed unmerged because no fix was found, and `retired` those closed because they had no reason left to exist.

## What it keeps

One row per project: a random 32-character id the plugin makes once per repo, the kind picked at opt-in (`src/rules.js` lists them), the country Cloudflare derives from the last send, the running counts (checked, caught, deep, merged, stalled, rounds, rebuilt, rebuiltCaught, rebuiltStalled, dropped and retired), how many of the checked PRs came from local review rounds (localChecked, 0 for a CI send), the time of the last send and the end of the last counted window. No repo names, usernames, code or IP addresses. `GET /total` never returns project ids.

## Limits

All in `src/rules.js`:

- Each count is a whole number from 0 to 500 per send, except `rounds`, which goes up to 25 000 (500 PRs at 50 rounds each).
- `caught` and `deep` never exceed `checked`. `stalled` never exceeds `caught`. `rounds` is at least `caught`, at least 3 for each `stalled` PR, and 0 when `caught` is 0.
- The rebuilds sit inside the checked PRs: `rebuiltStalled` never exceeds `rebuiltCaught`, nor `rebuiltCaught` `rebuilt`, and each bracket of rebuilds (never held back, held back below 3 rounds, stalled) fits inside the same bracket of the checked PRs.
- A send with `checked`, `caught`, `deep`, `merged`, `dropped` and `retired` all 0 is refused as nothing to add.
- A project sends at most once every 20 hours, and a window that overlaps one already counted is refused, so a send whose answer was lost and is sent again never counts twice.
- At most 200 new projects a day across all senders.
- Five sends a minute per IP through Cloudflare's rate limiter (`wrangler.jsonc`); the Worker never stores the IP.
- `GET /total` answers from a saved copy that one read every 5 minutes refreshes, so page loads never scan the projects table more often than that.
- Bodies over 1 KB are refused before parsing.

These keep casual inflation out, but an anonymous counter cannot prove a count is real, so the page shows these numbers apart from the maintainer's own.

## Deploy

From this folder, signed in with `npx wrangler@4.152.0 login` (wrangler stays pinned to a release at least two weeks old, so a hijacked new release never runs here; move the pin on purpose):

```
npx wrangler@4.152.0 d1 execute bindwright-counter --remote --file schema.sql   # first time, and after schema.sql gains a table
npx wrangler@4.152.0 deploy
```

A database made before the files in `migrations/` gets each one it lacks run once, in order, before the deploy that needs it, since the new Worker writes the columns they add:

```
npx wrangler@4.152.0 d1 execute bindwright-counter --remote --file migrations/0001_outcome_counts.sql
npx wrangler@4.152.0 d1 execute bindwright-counter --remote --file migrations/0002_local_checked.sql
```

Tests: `node --test engine/test/counter.test.js` from the repo root.
