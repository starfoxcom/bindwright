// The counter's storage on Cloudflare D1 (SQLite). Tables are in
// counter/schema.sql. No row holds an IP address, a repo name or a user.

import { FIELDS, dayOf } from "./rules.js";

const NAMES = [...FIELDS, "rounds", "localChecked"];
/** Each count's column: its name in a send, camelCase, written in snake_case. */
const COLUMNS = NAMES.map((name) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
const SUMS = COLUMNS.map((column, i) => `COALESCE(SUM(${column}), 0) AS ${NAMES[i]}`);
const AS_SENT = COLUMNS.map((column, i) => `${column} AS ${NAMES[i]}`);

/**
 * Wraps a D1 database binding with the two calls the handler needs. The
 * handler takes any object with the same methods, so tests pass an
 * in-memory one.
 */
export class D1Store {
  /** @param {D1Database} database the `DB` binding from wrangler.jsonc */
  constructor(database) {
    this._database = database;
  }

  /**
   * Adds one checked send to its project's totals and answers `{ outcome }`:
   * `"added"`; `"overlap"` with `coveredTo` when the send's window starts before
   * the end of one already counted, so a resent window never counts twice;
   * `"too-soon"` when the project sent less than `gapInMilliseconds` ago; or
   * `"day-full"` for a new project past `maxNewPerDay` today. The limits are
   * conditions of the writes themselves, run as one D1 batch, which is a
   * transaction: two sends arriving together cannot both pass a check.
   */
  async addSend({ send, country, timeInMilliseconds, gapInMilliseconds, maxNewPerDay }) {
    const day = dayOf(timeInMilliseconds);
    const counts = NAMES.map((name) => send[name]);
    // ?1 id, ?2 kind, ?3 country, then one per count; the rest follow the counts.
    const at = (offset) => `?${3 + counts.length + offset}`;
    const values = counts.map((_, i) => `?${4 + i}`).join(", ");
    const added = COLUMNS.map((column) => `${column} = ${column} + excluded.${column}`).join(",\n             ");
    const [, , upsert] = await this._database.batch([
      this._database.prepare("DELETE FROM new_projects WHERE day < ?1").bind(day),
      this._database
        .prepare(
          `INSERT OR IGNORE INTO new_projects (day, id)
           SELECT ?1, ?2
           WHERE NOT EXISTS (SELECT 1 FROM projects WHERE id = ?2)
             AND (SELECT COUNT(*) FROM new_projects WHERE day = ?1) < ?3`,
        )
        .bind(day, send.project, maxNewPerDay),
      this._database
        .prepare(
          `INSERT INTO projects (id, kind, country, ${COLUMNS.join(", ")}, last_send, covered_to)
           SELECT ?1, ?2, ?3, ${values}, ${at(1)}, ${at(5)}
           WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?1)
              OR EXISTS (SELECT 1 FROM new_projects WHERE day = ${at(2)} AND id = ?1)
           ON CONFLICT (id) DO UPDATE SET
             kind = excluded.kind,
             country = excluded.country,
             ${added},
             last_send = excluded.last_send,
             covered_to = excluded.covered_to
           WHERE projects.last_send <= excluded.last_send - ${at(3)} AND projects.covered_to <= ${at(4)}`,
        )
        .bind(send.project, send.kind, country, ...counts, timeInMilliseconds, day, gapInMilliseconds,
          send.from, send.to),
    ]);
    if (upsert.meta.changes > 0) return { outcome: "added" };
    const known = await this._database
      .prepare("SELECT covered_to FROM projects WHERE id = ?1")
      .bind(send.project)
      .first();
    if (known === null) return { outcome: "day-full" };
    if (known.covered_to > send.from) return { outcome: "overlap", coveredTo: known.covered_to };
    return { outcome: "too-soon" };
  }

  /**
   * The overall sums, projects per country and the top projects by `checked`, from the
   * saved copy. The first call after `maxAgeInMilliseconds` claims the refresh in one
   * conditional write, recomputes and saves; concurrent calls get the copy meanwhile.
   */
  async totals({ topProjects, timeInMilliseconds, maxAgeInMilliseconds }) {
    const [claim] = await this._database.batch([
      this._database
        .prepare("UPDATE totals_copy SET refreshed_at = ?1 WHERE id = 1 AND refreshed_at <= ?1 - ?2")
        .bind(timeInMilliseconds, maxAgeInMilliseconds),
    ]);
    if (claim.meta.changes === 0) {
      const copy = await this._database.prepare("SELECT body FROM totals_copy WHERE id = 1").first();
      return JSON.parse(copy.body);
    }
    const fresh = await this._computeTotals(topProjects);
    await this._database.batch([
      this._database.prepare("UPDATE totals_copy SET body = ?1 WHERE id = 1").bind(JSON.stringify(fresh)),
    ]);
    return fresh;
  }

  async _computeTotals(topProjects) {
    const [sums, countries, top] = await this._database.batch([
      this._database.prepare(
        `SELECT COUNT(*) AS projects, ${SUMS.join(", ")} FROM projects`,
      ),
      this._database.prepare(
        "SELECT country, COUNT(*) AS projects FROM projects GROUP BY country ORDER BY projects DESC",
      ),
      this._database
        .prepare(
          `SELECT kind, ${AS_SENT.join(", ")} FROM projects
           ORDER BY checked DESC, merged DESC LIMIT ?1`,
        )
        .bind(topProjects),
    ]);
    return { ...sums.results[0], countries: countries.results, top: top.results };
  }
}
