// /bindwright:update on a branch whose bind record is older than the record the clone's last update
// kept in git's folder: a git-ignored file, which stays as it is across branches, takes its base from
// that record, while a tracked file keeps the branch's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { STAGING } from "./bound-repo.js";
import { RULE, OTHER, needsPython, update, older } from "./update-run.js";

const TITLE = "a git-ignored file takes its base from the clone's last update, a tracked one from the branch";

test(TITLE, needsPython, async () => {
  // OTHER stands for a bound file the project ignores, as .claude/settings.local.json often is.
  // Both files hold today's text plus an edit of the project's own; the branch's record is older.
  const { repo, out } = await update((r) => {
    r.write(".gitignore", `${OTHER}\n`);
    r.write(".git/bindwright-pristine-after.json", JSON.stringify(r.pristine));
    for (const path of [RULE, OTHER]) {
      r.pristine.files[path] = older(r.read(path));
      r.write(path, `${r.read(path)}Our own line.\n`);
    }
  });
  assert.ok(out.unchanged.includes(OTHER), JSON.stringify(out));
  assert.equal(repo.peek(STAGING + OTHER), null, "nothing staged for the ignored file");
  assert.ok(!out.unchanged.includes(RULE), "the tracked file is decided against the branch's record");
  rmSync(repo.at(""), { recursive: true, force: true });
});
