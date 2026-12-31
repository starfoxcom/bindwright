// The settings layers (layers.js, layers.py): the order they resolve in, what
// the project can require, that unknown or bad values are listed and never
// applied, and that both twins give the same report for the same files.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTRAS, MARKERS, resolveLayers, runSettings } from "../layers.js";
import { python } from "./python.js";

const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
const answers = (advanced = {}, setup) =>
  ({ team: false, client: false, project: {}, advanced, ...(setup && { setup }) });

test("a later layer wins: local over project over personal", () => {
  const { settings } = resolveLayers({
    personal: { schema: 1, codeResearch: "none", tracker: "file" },
    project: answers({ codeResearch: "findwright", tracker: "github" }),
    local: { tracker: "file" },
  });
  assert.deepEqual(settings, {
    codeResearch: { value: "findwright", from: "project", required: false },
    tracker: { value: "file", from: "local", required: false },
  });
});

test("a value the project requires holds, and the overridden ones are noted", () => {
  const { settings, ignored } = resolveLayers({
    personal: { codeResearch: "none" },
    project: answers({ codeResearch: "findwright" }, { schema: 1, required: ["codeResearch"] }),
    local: { codeResearch: "none" },
  });
  assert.deepEqual(settings.codeResearch, { value: "findwright", from: "project", required: true });
  const note = "codeResearch (the project requires it)";
  assert.deepEqual(ignored, [`personal: ${note}`, `local: ${note}`]);
});

test("extras: required beats a no, a no beats recommended, and undecided stays null", () => {
  const { extras, ignored } = resolveLayers({
    personal: { extras: { "session-facts": false, tasks: false, "push-guard": true } },
    project: answers({}, { extras: { "session-facts": "required", tasks: "recommended", "ci-watch": "recommended" } }),
    local: { extras: { "push-guard": false } },
  });
  assert.deepEqual(extras, {
    "ci-watch": { project: "recommended", want: null, from: null },
    "push-guard": { project: null, want: false, from: "local" },
    "session-facts": { project: "required", want: true, from: "project" },
    tasks: { project: "recommended", want: false, from: "personal" },
  });
  assert.deepEqual(ignored, ["personal: extras.session-facts (the project requires it)"]);
});

test("unknown keys and bad values are listed, never applied", () => {
  const { settings, extras, ignored } = resolveLayers({
    personal: { tracker: "jira", run: "rm -rf ~", extras: { nope: true, tasks: "yes" } },
    project: answers({}, { required: ["tracker", 5], hooks: [] }),
    local: { extras: [] },
  });
  assert.deepEqual(settings, {});
  assert.deepEqual(extras, {});
  assert.deepEqual(ignored, [
    "personal: extras.nope", "personal: extras.tasks", "personal: run", "personal: tracker",
    "project: setup.hooks", "project: required.tracker", "project: required", "local: extras",
  ]);
});

test("a file from a newer Bindwright, or with a broken schema, is refused", () => {
  assert.throws(() => resolveLayers({ local: { schema: 2 } }), /local\.json was written by a newer Bindwright/);
  for (const schema of [0, 1.5, "1", null, true]) {
    const broken = () => resolveLayers({ personal: { schema } });
    assert.throws(broken, /settings\.json has no valid schema number/, String(schema));
  }
  const newer = () => resolveLayers({ project: answers({}, { schema: 9 }) });
  assert.throws(newer, /project\.json \(setup\) was written by a newer/);
  assert.doesNotThrow(() => resolveLayers({ personal: { schema: 1 }, local: {} }));
});

test("the extras list matches the mods setup ships, plus the file and setting extras", () => {
  const mods = readdirSync(join(engine, "..", "_core", "global-template", "mods"), { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => d.name);
  const files = [
    "attribution-guard", "browser-leftovers", "builder", "code-style", "global-instructions",
    "plugin-auto-update", "private-words", "push-guard", "reply-style", "sandbox", "session-title", "update-notice",
  ];
  assert.deepEqual(EXTRAS, [...mods, ...files].sort());
});

// A repo and a config folder with the given files; missing ones are left out.
// `repoPaths` maps a repo path to its text, or to null for a folder.
function scene({ personal, project, local, claudeMd, installed = [], repoPaths = {}, configFiles = {} }) {
  const root = mkdtempSync(join(tmpdir(), "bw-layers-"));
  const repo = join(root, "repo");
  const config = join(root, "config");
  const put = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof text === "string" || Buffer.isBuffer(text) ? text : JSON.stringify(text));
  };
  mkdirSync(repo, { recursive: true });
  if (personal !== undefined) put(join(config, "bindwright", "settings.json"), personal);
  if (project !== undefined) put(join(repo, ".bindwright", "project.json"), project);
  if (local !== undefined) put(join(repo, ".bindwright", "local.json"), local);
  if (claudeMd !== undefined) put(join(config, "CLAUDE.md"), claudeMd);
  for (const [path, text] of Object.entries(repoPaths)) {
    if (text === null) mkdirSync(join(repo, ...path.split("/")), { recursive: true });
    else put(join(repo, ...path.split("/")), text);
  }
  for (const path of installed) mkdirSync(join(config, ...path.split("/")), { recursive: true });
  for (const [path, text] of Object.entries(configFiles)) put(join(config, ...path.split("/")), text);
  return { root, repo, config };
}

test("drift: extras the project rates that this machine lacks and nobody declined", () => {
  const s = scene({
    personal: { extras: { tasks: false } },
    project: answers({}, { extras: { "session-facts": "recommended", tasks: "recommended", "ci-watch": "required" } }),
    installed: ["mods/session-facts"],
  });
  try {
    const out = runSettings(s.repo, s.config);
    assert.deepEqual(out.drift, ["ci-watch"]);
    assert.equal(out.installed["session-facts"], true);
    assert.equal(out.installed["push-guard"], false);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

// Both engines' --settings on the same scene; returns the JS report.
function both(files, extraEnv = {}) {
  const s = scene(files);
  try {
    const env = { ...process.env, ...extraEnv, CLAUDE_CONFIG_DIR: s.config };
    const run = (cmd, args) => spawnSync(cmd, [...args, "--settings", s.repo], { env, encoding: "utf8" });
    const js = run(process.execPath, [join(engine, "cli.js")]);
    const py = run(python, ["-I", join(engine, "bind.py")]);
    assert.equal(py.stdout, js.stdout, JSON.stringify(files));
    assert.equal(py.status, js.status);
    return JSON.parse(js.stdout);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
}

const needsPython = { skip: !python && "needs Python 3.8+" };

test("a personal layer cannot pick the custom tool, which only the project can define", needsPython, () => {
  const out = both({
    personal: { codeResearch: "custom" }, local: { codeResearch: "custom" },
    project: answers({ codeResearch: "findwright" }),
  });
  assert.deepEqual(out.settings.codeResearch, { value: "findwright", from: "project", required: false });
  assert.deepEqual(out.ignored, ["personal: codeResearch", "local: codeResearch"]);
});

test("a work language is kept when known, and an unknown one is listed, in both engines", needsPython, () => {
  const known = both({ personal: { language: "spanish" }, project: answers({}) });
  assert.deepEqual(known.settings.language, { value: "spanish", from: "personal", required: false });
  const unknown = both({ personal: { language: "klingon" }, project: answers({}) });
  assert.equal(unknown.settings.language, undefined);
  assert.deepEqual(unknown.ignored, ["personal: language"]);
});

test("a project that saved a removed tool resolves it as custom, in both engines", needsPython, () => {
  const out = both({ project: answers({ codeResearch: "codegraph" }) });
  assert.deepEqual(out.settings.codeResearch, { value: "custom", from: "project", required: false });
});

test("a state file that is a folder is refused with the same words in both engines", needsPython, () => {
  const out = both({ repoPaths: { ".bindwright/project.json": null } });
  assert.equal(out.error, ".bindwright/project.json cannot be read (it is a folder)");
});

test("a state folder that is a file is refused with the same words in both engines", needsPython, () => {
  const out = both({ repoPaths: { ".bindwright": "not a folder\n" } });
  assert.equal(out.error, ".bindwright/project.json cannot be read (a folder above it is a file)");
});

test("broken files fail alike in both engines", needsPython, () => {
  assert.equal(both({ local: "{not json" }).error, ".bindwright/local.json is not valid JSON");
  assert.equal(both({ personal: '{"schema": NaN}' }).error, "bindwright/settings.json is not valid JSON");
  assert.equal(both({ local: Buffer.from([0x7b, 0xff, 0x7d]) }).error, ".bindwright/local.json is not UTF-8 text");
  assert.equal(both({ local: `${"[".repeat(70)}${"]".repeat(70)}` }).error, ".bindwright/local.json nests too deeply");
  assert.equal(both({ local: "[]" }).error, ".bindwright/local.json must hold a JSON object");
  // Whole numbers past the double range: infinite in both engines, however many digits.
  const huge = both({ personal: `{"schema": 1${"0".repeat(400)}}` });
  assert.equal(huge.error, "bindwright/settings.json has no valid schema number");
  assert.deepEqual(both({ local: `{"tracker": ${"1".repeat(5000)}}` }).ignored, ["local: tracker"]);
  assert.deepEqual(both({}).settings, {});
});

test("global-instructions needs its marker on a line of CLAUDE.md", needsPython, () => {
  const marker = MARKERS["global-instructions"];
  const rows = [
    ["no CLAUDE.md", undefined, false],
    ["CLAUDE.md without the marker", "# My rules\n", false],
    ["the marker on its own line", `# My rules\n\n${marker}\n`, true],
    ["the marker with spaces, a tab and a CRLF ending", `# My rules\r\n \t${marker} \r\n`, true],
    ["the marker inside another line", `Keep ${marker} out\n`, false],
    ["a CLAUDE.md that is not UTF-8", Buffer.from([0x3c, 0xff, 0x3e]), false],
  ];
  for (const [name, claudeMd, want] of rows) {
    assert.equal(both({ claudeMd }).installed["global-instructions"], want, name);
  }
});

test("a guard counts as installed only while an entry runs its file with a program that exists", needsPython, () => {
  const entry = (command, file = "push-guard.py") => ({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [
    { type: "command", command, args: ["-I", "-c", "launch", `/home/me/.claude/hooks/${file}`] }] }] } });
  const guard = { "hooks/push-guard.py": "" };
  const node = process.execPath;
  const rows = [
    ["the file with no settings file", guard, false],
    ["the file with no entry", { ...guard, "settings.json": { hooks: {} } }, false],
    ["the file with another guard's entry", { ...guard, "settings.json": entry(node, "tool-rules.py") }, false],
    ["an entry with no file", { "settings.json": entry(node) }, false],
    ["an entry whose program path is gone", { ...guard, "settings.json": entry(join(tmpdir(), "bw-gone")) }, false],
    ["an entry whose bare program is not on PATH", { ...guard, "settings.json": entry("bw-no-python") }, false],
    ["an entry whose program exists", { ...guard, "settings.json": entry(node) }, true],
    ["an entry whose program cannot be judged", { ...guard, "settings.json": entry("$PY") }, true],
  ];
  for (const [name, configFiles, want] of rows) assert.equal(both({ configFiles }).installed["push-guard"], want, name);
  // An empty PATHEXT entry, as a trailing `;` leaves, still finds a bare name the shell runs.
  const bare = { ...guard, "settings.json": entry("node") };
  const PATHEXT = `${process.env.PATHEXT ?? ".EXE"};`;
  assert.equal(both({ configFiles: bare }, { PATHEXT }).installed["push-guard"], true, "a PATHEXT ending in ;");
  assert.equal(both({ configFiles: bare }, { PATHEXT: undefined }).installed["push-guard"], true, "no PATHEXT");
});

test("plugin auto-update counts as installed only while the wrights entry turns it on", needsPython, () => {
  const wrights = (entry) => ({ "settings.json": { extraKnownMarketplaces: { wrights: entry } } });
  const rows = [
    ["no settings file", {}, false],
    ["no marketplace entry", { "settings.json": { extraKnownMarketplaces: {} } }, false],
    ["an entry without autoUpdate", wrights({ source: { source: "github" } }), false],
    ["autoUpdate false", wrights({ autoUpdate: false }), false],
    ["autoUpdate as a string", wrights({ autoUpdate: "true" }), false],
    ["an entry that is not an object", wrights(true), false],
    ["a settings file that is not JSON", { "settings.json": "{" }, false],
    ["autoUpdate true", wrights({ autoUpdate: true }), true],
  ];
  for (const [name, configFiles, want] of rows) {
    assert.equal(both({ configFiles }).installed["plugin-auto-update"], want, name);
  }
});

test("sandbox counts as installed only while settings turn the sandbox on", needsPython, () => {
  const sandbox = (value) => ({ "settings.json": { sandbox: value } });
  const rows = [
    ["no settings file", {}, false],
    ["no sandbox section", { "settings.json": { model: "opus" } }, false],
    ["sandbox enabled false", sandbox({ enabled: false }), false],
    ["sandbox enabled as a string", sandbox({ enabled: "true" }), false],
    ["a sandbox that is not an object", sandbox(true), false],
    ["sandbox enabled true", sandbox({ enabled: true }), true],
  ];
  for (const [name, configFiles, want] of rows) {
    assert.equal(both({ configFiles }).installed.sandbox, want, name);
  }
});

test("a project cannot rate plugin auto-update, which only computers with a wrights install have", needsPython, () => {
  const setup = { schema: 1, extras: { "plugin-auto-update": "required" } };
  const out = both({ project: answers({}, setup), personal: { extras: { "plugin-auto-update": true } } });
  assert.deepEqual(out.ignored, ["project: extras.plugin-auto-update"]);
  assert.deepEqual(out.extras["plugin-auto-update"].from, "personal");
  assert.deepEqual(out.drift, []);
});

// Seeded, so a failure names a case that replays.
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const VALUES = [
  true, false, null, 0, 1, 1.0, 1.5, 2, -1, 1e300, "", "1", "github", "file", "jira", "findwright", "custom",
  "required", "recommended", "yes", [], ["codeResearch"], ["tracker", "x"], {}, { a: 1 }, "é", "\u{1f600}",
];
const KEYS = ["schema", "codeResearch", "tracker", "extras", "required", "setup", "0", "10", "z", "é"];

function pick(rand, list) {
  return list[Math.floor(rand() * list.length)];
}

function randomLayer(rand, depth = 0) {
  const out = {};
  const n = Math.floor(rand() * 5);
  for (let i = 0; i < n; i++) {
    const key = pick(rand, KEYS);
    if (key === "extras") {
      const extras = {};
      const names = [...EXTRAS, "nope", "0"];
      for (let j = Math.floor(rand() * 4); j > 0; j--) extras[pick(rand, names)] = pick(rand, VALUES);
      out.extras = extras;
    } else if (key === "setup" && depth === 0) {
      out.setup = randomLayer(rand, 1);
    } else {
      out[key] = pick(rand, VALUES);
    }
  }
  // Mostly valid schemas, so most cases get past the schema check.
  if (rand() < 0.7) out.schema = 1;
  return out;
}

test("a __proto__ key is an unknown key like any other, in both engines", needsPython, () => {
  const personal = '{"__proto__": {"tracker": "file"}, "schema": 1}';
  const out = both({ personal, local: '{"extras": {"__proto__": true}}' });
  assert.deepEqual(out.ignored, ["personal: __proto__", "local: extras.__proto__"]);
  assert.deepEqual(out.settings, {});
});

test("both engines resolve a seeded sweep of odd layers alike", needsPython, () => {
  let resolved = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const rand = random(seed);
    const project = answers({ codeResearch: pick(rand, VALUES), tracker: pick(rand, VALUES) }, randomLayer(rand));
    const out = both({ personal: randomLayer(rand), project, local: randomLayer(rand) });
    if (!out.error) resolved += 1;
  }
  assert.ok(resolved >= 15, `only ${resolved} of 30 cases resolved`);
});
