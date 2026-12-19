import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = path => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");

// The away rules the session-facts mod puts on the facts line: the single-quoted pieces its
// AWAY_RULES constant joins with `+`.
function modRules() {
  const source = read("_core/global-template/mods/session-facts/hooks/away.ts");
  const body = source.match(/export const AWAY_RULES =\n([\s\S]*?)\n\n/);
  assert.ok(body, "away.ts declares AWAY_RULES");
  return [...body[1].matchAll(/'([^']*)'/g)].map(piece => piece[1]).join("");
}

test("the facts line's away rules are the rules the /bindwright:away skill quotes and sends", () => {
  const skill = read("plugin/skills/away/SKILL.md");
  assert.ok(
    skill.includes(`\n> The user is away from the computer: ${modRules()}.\n`),
    "plugin/skills/away/SKILL.md quotes the session-facts mod's AWAY_RULES word for word",
  );
});
