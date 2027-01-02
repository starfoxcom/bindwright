// The review jobs run the runner's own Python, whatever a pull request's files tell a version
// manager on the runner to run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The scripts of every step with that name in a review workflow.
function scriptsOf(file, name) {
  const text = readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const found = new RegExp(`- name: ${name}\\n(?: {8}.*\\n)*? {8}run: \\|\\n((?: {10}.*\\n)+)`, "g");
  return [...text.matchAll(found)].map((match) => match[1].replace(/^ {10}/gm, ""));
}
const steps = scriptsOf("claude-code-review.yml", "Look for Python on the runner");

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

test("a job that takes the runner's Python keeps its virtual environment, not the checkout's pick", { skip }, (t) => {
  const pins = [["claude-code-review.yml", 6], ["claude.yml", 5]].flatMap(([file, jobs]) => {
    const scripts = scriptsOf(file, "Pin the runner's Python");
    assert.equal(scripts.length, jobs, file);
    return scripts;
  });
  const [pin, ...others] = new Set(pins);
  assert.deepEqual(others, [], "every job runs the same step");

  const dir = mkdtempSync(join(tmpdir(), "runner python-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = join(dir, "env");
  mkdirSync(join(dir, "shims"));
  const made = spawnSync("/usr/bin/python3", ["-m", "venv", "--without-pip", env], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  // A version manager that runs what the current folder names, and its global version elsewhere.
  const shim = `#!/bin/bash\n[ ! -f .tool-versions ] || exec echo from the pull request\n` +
    `exec "${env}/bin/python3" "$@"\n`;
  writeFileSync(join(dir, "shims", "python3"), shim, { mode: 0o755 });
  writeFileSync(join(dir, ".tool-versions"), "");

  const added = join(dir, "added-path");
  const PATH = `${join(dir, "shims")}:${process.env.PATH}`;
  const bash = (script, cwd, path) => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script],
    { cwd, encoding: "utf8",
      env: { ...process.env, PATH: path, RUNNER_TEMP: dir, GITHUB_PATH: added, GITHUB_OUTPUT: join(dir, "output") } });
  const prefix = "python3 -I -c 'import sys; print(sys.prefix)'";
  assert.equal(bash(prefix, dir, PATH).stdout.trim(), "from the pull request");
  const run = bash(pin, "/", PATH);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(bash(prefix, dir, `${readFileSync(added, "utf8").trim()}:${PATH}`).stdout.trim(), env);
});
