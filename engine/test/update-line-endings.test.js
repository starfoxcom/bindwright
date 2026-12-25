// An update that changes nothing leaves a checkout with CRLF line endings, as git makes one on
// Windows, byte for byte as it was: a rewrite would show in git as a change with an empty diff.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { PRISTINE, makeRepo } from "./bound-repo.js";
import { needsPython, engines } from "./update-run.js";

// Every file of the repo outside .git, by its full path, with its text.
function textsIn(root) {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const paths = entries.map((entry) => join(entry.parentPath, entry.name));
  const outsideGit = paths.filter((path) => !path.slice(root.length).split(/[\\/]/).includes(".git"));
  return new Map(outsideGit.map((path) => [path, readFileSync(path, "utf8")]));
}

for (const [program, args] of engines) {
  const name = args[0].endsWith(".js") ? "JavaScript" : "Python";
  test(`the ${name} engine's second update leaves every CRLF file as it is`, needsPython, async () => {
    const repo = await makeRepo(() => {});
    const root = repo.at("");
    const update = () => {
      const run = spawnSync(program, [...args, "--update", root], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
    };
    const toCrlf = () => {
      for (const [path, text] of textsIn(root)) writeFileSync(path, text.replace(/\r?\n/g, "\r\n"));
    };
    toCrlf();
    update();
    assert.notEqual(JSON.parse(readFileSync(repo.at(PRISTINE), "utf8")).version, "0.0.1", "the record still moves on");
    toCrlf();
    const before = textsIn(root);
    update();
    const rewritten = [...textsIn(root)].filter(([path, text]) => before.get(path) !== text).map(([path]) => path);
    assert.deepEqual(rewritten, []);
  });
}
