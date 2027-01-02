// The steps that keep a review's own Python, and the gate, out of reach of what runs on the machine:
// they are taken from the workflow files and run here, on Linux.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workflow = (file) =>
  readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const DEEP = workflow("claude.yml");
const BOTH = [["claude.yml", DEEP], ["claude-code-review.yml", workflow("claude-code-review.yml")]];

// The script of the first step with that name.
function scriptOf(text, name) {
  const header = `- name: ${name}\\n(?: {8}.*\\n)*? {8}run: \\|\\n`;
  const found = text.match(new RegExp(`${header}((?:(?: {10}.*)?\\n)+)`));
  assert.ok(found, `no step "${name}"`);
  return found[1].replace(/^ {10}/gm, "");
}

const tools = spawnSync("bash", ["-c", "/usr/bin/python3 -I -c '' && jq --version && [ -d /proc/self ]"]);
const skip = (process.platform !== "linux" || tools.status !== 0) && "needs Linux, /usr/bin/python3 and jq";

function setUp(t) {
  const dir = mkdtempSync(join(tmpdir(), "deep review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = (folder, name, line) => {
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, name), `#!/bin/bash\n${line}\n`, { mode: 0o755 });
    return join(dir, folder);
  };
  const files = { GITHUB_PATH: join(dir, "added-path"), GITHUB_OUTPUT: join(dir, "output") };
  for (const file of Object.values(files)) writeFileSync(file, "");
  const bash = (script, env = {}) => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script],
    { cwd: "/", env: { ...process.env, RUNNER_TEMP: dir, ...files, ...env }, encoding: "utf8" });
  return { dir, program, bash, output: () => readFileSync(files.GITHUB_OUTPUT, "utf8"),
    addedPath: () => readFileSync(files.GITHUB_PATH, "utf8").trim() };
}

test("a BASH_ENV file on the runner does not put its own python3 back in front", { skip }, (t) => {
  for (const [file, text] of BOTH) {
    const { dir, program, bash, addedPath } = setUp(t);
    const shims = program("shims", "python3", "echo from the version manager");
    writeFileSync(join(dir, "profile"), `PATH="${shims}:$PATH"\n`);
    const runner = { BASH_ENV: join(dir, "profile") };
    const ofWorkflow = text.match(/^env:\n(?: {2}.*\n)*? {2}BASH_ENV: "(.*)"\n/m);
    assert.ok(ofWorkflow, `${file} sets no BASH_ENV`);
    const job = { ...runner, BASH_ENV: ofWorkflow[1] };

    assert.equal(bash(scriptOf(text, "Pin the runner's Python"), job).status, 0, file);
    const PATH = `${addedPath()}:${process.env.PATH}`;
    const which = "python3 -I -c 'print(\"pinned\")'";
    assert.equal(bash(which, { ...runner, PATH }).stdout.trim(), "from the version manager");
    assert.equal(bash(which, { ...job, PATH }).stdout.trim(), "pinned", file);
  }
});

test("the pin step stops only where a version manager could pick the Python, and says why", { skip }, (t) => {
  // A chmod that does nothing leaves a script that cannot start, as a noexec temp folder does.
  const noScripts = ["chmod", "exit 0"];
  const shim = ["python3", 'exec /usr/bin/python3 "$@"'];
  const rows = [
    ["no scripts run, and python3 is the program itself", [noScripts], 0, /^$/, false],
    ["no scripts run, and a version manager is in between", [noScripts, shim], 1, /temp folder .* does not run/, false],
    ["no Python", [["python3", "exit 127"]], 1, /python3 does not run/, true],
  ];
  for (const [file, text] of BOTH) {
    for (const [name, fakes, status, message, isPython] of rows) {
      const { dir, program, bash, output, addedPath } = setUp(t);
      for (const [command, line] of fakes) program("fakes", command, line);
      const PATH = `${join(dir, "fakes")}:/usr/bin:${process.env.PATH}`;
      const run = bash(scriptOf(text, "Pin the runner's Python"), { PATH, BASH_ENV: "" });
      assert.equal(run.status, status, `${file}, ${name}: ${run.stderr}`);
      assert.match(run.stdout.trim(), message, name);
      assert.equal(output().includes("found=no"), isPython, name);
      assert.equal(addedPath(), "", name);
    }
  }
});

test("the answer check runs the saved Python, not a python3 an attempt could have replaced", { skip }, (t) => {
  const sweep = DEEP.match(/ {6}DEEP_SWEEP: \|\n((?: {8}.*\n)+)/)[1].replace(/^ {8}/gm, "");
  const answer = "exit 0\n";
  const sum = (text) => createHash("sha256").update(text).digest("hex");
  for (const [name, onDisk, posted] of [["untouched", answer, "yes"], ["rewritten", "echo forged\n", "no"]]) {
    const { dir, program, bash, output } = setUp(t);
    writeFileSync(join(dir, "deep-answer.sh"), onDisk);
    writeFileSync(join(dir, "gate.py"), "");
    bash(scriptOf(DEEP, "Check the first attempt's review"), {
      PATH: `${program("python-x", "python3", "exit 0")}:${process.env.PATH}`, PYTHON: "/usr/bin/python3",
      DEEP_SWEEP: sweep, DEEP_ATTEMPT_ID: `deep-test-${process.pid}`, GATE: join(dir, "gate.py"), GATE_SUM: sum(""),
      ANSWER_SUM: sum(answer),
    });
    assert.equal(output().trim(), `posted=${posted}`, name);
  }
});

// A gh that answers the calls in `calls`, a shell case arm each, logs the writes and refuses any other call.
const fakeGh = (calls) => `
case "$*" in
  ${calls}
  *) echo "unexpected call: $*" >&2; exit 1 ;;
esac`;
const checksOf = (name, file) =>
  `"api repos/o/r/commits/"*"/check-runs?check_name=${name}&per_page=100 --jq "*)
    jq -r "\${@: -1}" "$RUNNER_TEMP/${file}" ;;`;

test("without Python, the last job fails the status the merge counts, and the older check where there is one",
  { skip }, (t) => {
    const older = [{ id: 3, name: "Claude On-Demand" }];
    const rows = [
      ["one check", [], 0, 0, ["POST"]],
      ["two checks", older, 0, 0, ["POST", "PATCH"]],
      ["the first two calls fail", older, 2, 0, ["POST", "POST", "POST", "PATCH"]],
      ["the status is never written", older, 9, 1, ["POST", "POST", "POST", "PATCH"]],
    ];
    for (const [name, checks, refused, status, expected] of rows) {
      const { dir, program, bash } = setUp(t);
      writeFileSync(join(dir, "older.json"), JSON.stringify({ check_runs: checks }));
      const gh = fakeGh(`${checksOf("Claude%20On-Demand", "older.json")}
  "api -X POST repos/o/r/statuses/abc -f state=failure -f context=Review gate "*) echo POST >> "$RUNNER_TEMP/writes"
    [ "$(grep -c POST "$RUNNER_TEMP/writes")" -gt ${refused} ] ;;
  "api -X PATCH repos/o/r/check-runs/3 "*conclusion=failure*) echo PATCH >> "$RUNNER_TEMP/writes" ;;`);
      program("fakes", "sleep", "exit 0");
      const run = bash(scriptOf(DEEP, "Fail the gate when its script cannot run"), {
        PATH: `${program("fakes", "gh", gh)}:${process.env.PATH}`, REPO: "o/r", HEAD_SHA: "abc",
        REASON: "python3 does not run on the runner", RUN_URL: "https://example.test/run",
      });
      assert.equal(run.status, status, `${name}: ${run.stderr}`);
      assert.deepEqual(readFileSync(join(dir, "writes"), "utf8").trim().split("\n"), expected, name);
      assert.equal(run.stdout.includes("an earlier result there stands"), status === 1, name);
    }
  });

test("the last job's stamp outranks the request time and every stored result", { skip }, (t) => {
  const [head, base] = ["a", "b"].map((letter) => letter.repeat(40));
  const asked = BigInt(Date.UTC(2027, 0, 1)) * 1000000n;
  const rows = [
    ["an earlier run that joined after this request", `deep=pass;deep_by=${asked + 5n}.1.1`, asked + 6n],
    ["a stored stamp just at the request", `deep=pass;deep_by=${asked}.1.1`, asked + 1n],
    ["an older result there", "deep=pass;deep_by=7.1.1", asked],
    ["no result there", "", asked],
  ];
  for (const [name, stored, stamp] of rows) {
    const { dir, program, bash, output } = setUp(t);
    writeFileSync(join(dir, "pull.json"), JSON.stringify({ head: { sha: head }, base: { sha: base } }));
    writeFileSync(join(dir, "gate.json"), JSON.stringify({ check_runs: [
      { id: 7, name: "Review gate", external_id: stored }, { id: 3, name: "Review gate", external_id: "deep_by=9.1.1" },
    ] }));
    const gh = fakeGh(`"api repos/o/r/pulls/9 --jq "*) jq -r "\${@: -1}" "$RUNNER_TEMP/pull.json" ;;
  ${checksOf("Review%20gate", "gate.json")}`);
    const run = bash(scriptOf(DEEP, "Find the commit when the hold job did not"), {
      PATH: `${program("fakes", "gh", gh)}:${process.env.PATH}`,
      REPO: "o/r", PR_NUMBER: "9", ASKED_AT: "2027-01-01T00:00:00Z",
    });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.equal(output(), `head_sha=${head}\nbase_sha=${base}\nstamp=${stamp}\n`, name);
  }
});

test("a base without the gate script fails the gate with the default branch's copy", { skip }, (t) => {
  const rows = [
    ["the base holds it", { GATE_SHA: "", BASE_SHA: "has-gate" }, "has-gate"],
    ["the base lacks it", { GATE_SHA: "", BASE_SHA: "no-gate" }, "main"],
    ["the held commit cannot be read", { GATE_SHA: "no-gate", BASE_SHA: "has-gate" }, null],
  ];
  const gh = fakeGh(`*"review_gate.py?ref=no-gate --jq .content") echo '{"message":"Not Found"}'; exit 1 ;;
  "api repos/o/r/contents/.github/scripts/review_gate.py?ref="*) ref=\${2##*=}; printf %s "$ref" | base64 ;;`);
  for (const [name, commits, used] of rows) {
    const { dir, program, bash, output } = setUp(t);
    const run = bash(scriptOf(DEEP, "Fetch the gate script"), {
      PATH: `${program("fakes", "gh", gh)}:${process.env.PATH}`, REPO: "o/r", DEFAULT_BRANCH: "main", ...commits,
    });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    const script = join(dir, "gate", "review_gate.py");
    assert.equal(output(), used === null ? "" : `script=${script}\n`, name);
    if (used !== null) assert.equal(readFileSync(script, "utf8"), used, name);
  }
});
