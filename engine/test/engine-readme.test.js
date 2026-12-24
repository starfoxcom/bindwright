import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { python } from "./python.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("the README's file table has a row for every engine file the helper ships", {
  skip: !python && "needs Python 3.8+",
}, () => {
  const script = "import json, pack_plugin; print(json.dumps(pack_plugin.ENGINE_FILES))";
  const listed = spawnSync(python, ["-c", script], { cwd: join(ROOT, "tools"), encoding: "utf8" });
  assert.equal(listed.status, 0, listed.stderr);
  const readme = readFileSync(join(ROOT, "engine", "README.md"), "utf8");
  const firstCells = [...readme.matchAll(/^\| (`[^|]+) \|/gm)].map(([, cell]) => cell).join(" ");
  const described = new Set([...firstCells.matchAll(/`([^`]+)`/g)].map(([, name]) => name));
  assert.deepEqual(JSON.parse(listed.stdout).filter((name) => !described.has(name)), []);
});
