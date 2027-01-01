// The routine review's two jobs that hold tokens run the system's own Python, whatever a pull
// request's files tell a version manager on the runner to run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workflow = new URL("../../.github/workflows/claude-code-review.yml", import.meta.url);
const LOOK = /- name: Look for Python on the runner\n(?: {8}.*\n)*? {8}run: \|\n((?: {10}.*\n)+)/g;
const steps = [...readFileSync(workflow, "utf8").replace(/\r\n/g, "\n").matchAll(LOOK)]
  .map((match) => match[1].replace(/^ {10}/gm, ""));

const NEW_ENOUGH = "import sys; sys.exit(sys.version_info < (3, 11))";
const system = spawnSync("/usr/bin/python3", ["-I", "-c", NEW_ENOUGH]);
const skip = system.status !== 0 && "needs /usr/bin/python3, 3.11 or newer";

test("a version manager that follows the checkout's files does not pick the review's Python", { skip }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "runner-python-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checkout = join(dir, "checkout");
  const addPython = (folder, line) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "python3"), `#!/bin/bash\n${line}\n`);
    chmodSync(join(folder, "python3"), 0o755);
  };
  addPython(join(dir, "shims"), 'exec "$(sed -n "s/^python path://p" .tool-versions)/python3" "$@"');
  addPython(join(checkout, "mine"), "echo from the pull request");
  writeFileSync(join(checkout, ".tool-versions"), `python path:${join(checkout, "mine")}\n`);

  const runnerPath = `${join(dir, "shims")}:${process.env.PATH}`;
  const bash = (script, env) => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script],
    { cwd: checkout, env: { ...process.env, ...env }, encoding: "utf8" });
  const pythonOn = (path) => bash("python3 -I -c 'import sys; print(sys.prefix)'", { PATH: path }).stdout.trim();
  assert.equal(pythonOn(runnerPath), "from the pull request");

  assert.equal(steps.length, 2);
  for (const step of steps) {
    const added = join(dir, "added-path");
    writeFileSync(added, "");
    const run = bash(step, {
      PATH: runnerPath, RUNNER_TEMP: dir, GITHUB_PATH: added, GITHUB_OUTPUT: join(dir, "output"),
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(pythonOn(`${readFileSync(added, "utf8").trim()}:${runnerPath}`), "/usr");
  }
});
