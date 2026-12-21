// /bindwright:doctor on throwaway repos: a healthy repo passes every check,
// and each broken part gets its own plain finding with a fix. Both engines
// run each case and must report the same.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { bind } from "../bind.js";
import { defaults } from "../model.js";
import { applyFiles } from "../apply.js";
import { cliVersionFrom } from "../doctor.js";
import { python } from "./python.js";

const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
const coreFiles = JSON.parse(readFileSync(join(engine, "core-files.json"), "utf8"));
const readFile = async (p) => readFileSync(join(engine, "..", p), "utf8");
const VERSION = readFileSync(join(engine, "..", "VERSION"), "utf8").trim().replace(/^v+/, "");
const STAGING = ".bindwright/incoming/";

// A repo bound and set up as of today's VERSION; `change(at)` breaks it.
async function scene(change) {
  const root = mkdtempSync(join(tmpdir(), "bw-doctor-"));
  const repo = join(root, "repo");
  const config = join(root, "config");
  const files = await bind(defaults(), { readFile, coreFiles, year: 2026, version: VERSION });
  applyFiles([...files.entries()], repo);
  const at = (p) => join(repo, ...p.split("/"));
  for (const [dest, text] of files) {
    if (dest.startsWith(STAGING)) writeFileSync(at(dest.slice(STAGING.length)), text);
  }
  rmSync(at(STAGING), { recursive: true, force: true });
  change({ at, config });
  return { root, repo, config };
}

const engines = [[process.execPath, [join(engine, "cli.js")]], [python, ["-I", join(engine, "bind.py")]]];

// Both engines' --doctor on identical scenes; returns the shared report.
// `extraArgs(scene)` adds command-line options built from the scene's folders.
async function doctor(change = () => {}, agent = "claude-code_2-1-316_agent", extraArgs = () => []) {
  const outs = [];
  for (const [cmd, args] of python ? engines : engines.slice(0, 1)) {
    const s = await scene(change);
    try {
      const env = { ...process.env, CLAUDE_CONFIG_DIR: s.config, AI_AGENT: agent };
      const out = spawnSync(cmd, [...args, "--doctor", s.repo, ...extraArgs(s)], { env, encoding: "utf8" });
      outs.push(out.stdout.replaceAll(JSON.stringify(s.repo).slice(1, -1), "<repo>"));
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }
  if (outs.length === 2) assert.equal(outs[1], outs[0], "both engines alike");
  return JSON.parse(outs[0]);
}

const needsPython = { skip: !python && "needs Python 3.8+" };
const failing = (report) => report.checks.filter((c) => !c.ok).map((c) => c.id);

test("the CLI version is read from the session's own agent name", () => {
  assert.deepEqual(cliVersionFrom("claude-code_2-1-286_agent"), [2, 1, 286]);
  for (const bad of [undefined, "", "claude-code", "other_2-1-286_agent"]) assert.equal(cliVersionFrom(bad), null);
});

test("a healthy repo passes every check", needsPython, async () => {
  const report = await doctor();
  assert.equal(report.problems, 0, JSON.stringify(failing(report)));
  const ids = ["state", "hooks", "version", "guards", "staged", "instructions", "settings", "extras", "cli"];
  assert.deepEqual(report.checks.map((c) => c.id), ids);
});

test("instruction files near Claude Code's limit are named, and a rule loaded by path is not counted", needsPython,
  async () => {
    // Saved with a byte-order mark, as some Windows editors do.
    const scoped = `﻿---\npaths:\n\n  # sources\n  - "src/**"\n---\n${"x".repeat(200000)}`;
    const quiet = await doctor(({ at }) => writeFileSync(at(".claude/rules/big.md"), scoped));
    assert.ok(!failing(quiet).includes("instructions"), "a path-scoped rule loads only for its files");
    const flow = `---\npaths: ["**",\n  "src/**"]\n---\n${"x".repeat(200000)}`;
    const wrapped = await doctor(({ at }) => {
      writeFileSync(at(".claude/rules/wrapped.md"), flow);
      writeFileSync(at(".claude/rules/blank.md"), `---\npaths: [""]\n---\n${"x".repeat(200000)}`);
    });
    assert.ok(!failing(wrapped).includes("instructions"),
      "a flow list that runs onto the next line, or holds only empty items, stays scoped");
    const loaded = await doctor(({ at }) => {
      writeFileSync(at(".claude/rules/spaced.md"), `---\npaths: [ ] # none yet\n---\n${"x".repeat(50000)}`);
      writeFileSync(at(".claude/rules/null.md"), `---\npaths: ~\n---\n${"x".repeat(49000)}`);
      writeFileSync(at(".claude/rules/open.md"), `---\npaths:\n  - "src/**"\n${"x".repeat(48000)}`);
    });
    // An empty or null paths: lists no path, and front matter that never closes is none, so each rule loads.
    const named = new RegExp("The largest: \\.claude/rules/spaced\\.md \\(50\\.0k\\), "
      + "\\.claude/rules/null\\.md \\(49\\.0k\\), \\.claude/rules/open\\.md \\(48\\.0k\\)\\.$");
    assert.match(loaded.checks.find((c) => c.id === "instructions").say, named);

    const loud = await doctor(({ at, config }) => {
      writeFileSync(at("CLAUDE.md"), "é".repeat(110000));
      const shared = join(config, "..", "shared-rules");
      mkdirSync(shared, { recursive: true });
      writeFileSync(join(shared, "client-notes.md"), "y".repeat(15000));
      mkdirSync(join(config, "rules"), { recursive: true });
      symlinkSync(shared, join(config, "rules", "shared"), "junction");
      symlinkSync(join(config, "rules"), join(config, "rules", "loop"), "junction");
      // The repo reaches the same personal rules through a link of its own.
      symlinkSync(shared, at(".claude/rules/linked"), "junction");
    });
    const found = loud.checks.find((c) => c.id === "instructions");
    assert.equal(found.ok, false);
    // Counted once: a second copy, through the loop or the repo's link, would fill the third place.
    const largest = new RegExp("The largest: CLAUDE\\.md \\(110\\.0k\\), a rule in ~/\\.claude/rules \\(15\\.0k\\), "
      + "(?!a rule in)[^,]+\\.$");
    assert.match(found.say, largest, "a linked folder is read once and a loop ends");
    assert.doesNotMatch(found.say, /client-notes/, "a personal rule's name stays out, however it is reached");
  });

test("the instructions total is split between the repo and ~/.claude", needsPython, async () => {
  const report = await doctor(({ at, config }) => {
    mkdirSync(join(config, "rules"), { recursive: true });
    writeFileSync(join(config, "CLAUDE.md"), "p".repeat(1000));
    writeFileSync(join(config, "rules", "mine.md"), "p".repeat(2000));
    writeFileSync(at(".claude/rules/big.md"), "x".repeat(60000));
  });
  const say = report.checks.find((c) => c.id === "instructions").say;
  assert.match(say, /of it from this repo and 3\.0k from ~\/\.claude\. /);
  assert.match(say, /The largest: \.claude\/rules\/big\.md \(60\.0k\)/);
});

// Each row: the index's text (null: no file at the given path), whether the path is passed, and the
// sentence the instructions check ends with (null: none).
const PAST = "It is past the 200 lines or 25KB Claude Code loads, so the rest of it never reaches a session.";
const MEMORY_ROWS = [
  { name: "a 3,000-character index adds 3.0k", index: "x".repeat(3000), note: "adds 3.0k more." },
  { name: "exactly 200 lines is not past the limit", index: `${"x".repeat(99)}\n`.repeat(200),
    note: "adds 20.0k more." },
  { name: "250 short lines count the first 200", index: `${"x".repeat(99)}\n`.repeat(250),
    note: `adds 20.0k more. ${PAST}` },
  { name: "30,000 bytes in 10 lines count 25,000", index: `${"x".repeat(2999)}\n`.repeat(10),
    note: `adds 25.0k more. ${PAST}` },
  { name: "bytes that are not UTF-8 are past the limit once the count is cut",
    index: Buffer.alloc(9000, 0xff), note: `adds 8.3k more. ${PAST}` },
  { name: "a path with no file there gives no note", index: null, note: null },
  { name: "no path given gives no note", index: "x".repeat(3000), unpassed: true, note: null },
];

test("the memory index the session names is noted in the instructions check", needsPython, async (t) => {
  const plain = (await doctor()).checks.find((c) => c.id === "instructions").say;
  for (const row of MEMORY_ROWS) {
    await t.test(row.name, async () => {
      const file = (s) => join(s.root, "memory", "MEMORY.md");
      const change = ({ at }) => {
        if (row.index === null) return;
        const path = join(dirname(at("x")), "..", "memory", "MEMORY.md");
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, row.index);
      };
      const report = await doctor(change, undefined, (s) => (row.unpassed ? [] : ["--memory-index", file(s)]));
      const say = report.checks.find((c) => c.id === "instructions").say;
      assert.equal(say, row.note ? `${plain} Auto memory's index (MEMORY.md) ${row.note}` : plain);
    });
  }
});

test("broken or missing state files stop at the first check, with the fix", needsPython, async () => {
  const broken = await doctor(({ at }) => writeFileSync(at(".bindwright/project.json"), "{"));
  assert.deepEqual(broken.checks.map((c) => c.id), ["state", "hooks"]);
  assert.match(broken.checks[0].say, /project\.json is not valid JSON/);
  assert.match(broken.checks[0].fix, /git checkout -- \.bindwright\//);
  const invalid = await doctor(({ at }) => writeFileSync(at(".bindwright/project.json"), '{"team": 1}'));
  assert.match(invalid.checks[0].say, /saved answers .* are broken: Invalid answers/);
  assert.match(invalid.checks[0].fix, /^Correct the answer/);
  const none = await doctor(({ at }) => rmSync(at(".bindwright/pristine.json")));
  assert.equal(none.checks[0].fix, "Run /bindwright:setup.");
});

test("a missing guard, an old repo and waiting staged files are each named", needsPython, async () => {
  const report = await doctor(({ at }) => {
    rmSync(at(".claude/hooks/push-guard.py"));
    const pristine = JSON.parse(readFileSync(at(".bindwright/pristine.json"), "utf8"));
    writeFileSync(at(".bindwright/pristine.json"), JSON.stringify({ ...pristine, version: "0.0.1" }));
    mkdirSync(dirname(at(`${STAGING}docs/x.md`)), { recursive: true });
    writeFileSync(at(`${STAGING}docs/x.md`), "x\n");
  });
  assert.deepEqual(failing(report), ["version", "guards", "staged"]);
  const say = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.match(say.version.fix, /\/bindwright:update/);
  assert.match(say.guards.say, /push-guard\.py\. Force pushes are not blocked here/);
  assert.match(say.staged.say, /1 staged file\(s\) .*: docs\/x\.md\./);
});

test("a plugin older than the repo, or no readable version, is named with its own fix", needsPython, async () => {
  const withVersion = (version) => doctor(({ at }) => {
    const pristine = JSON.parse(readFileSync(at(".bindwright/pristine.json"), "utf8"));
    writeFileSync(at(".bindwright/pristine.json"), JSON.stringify({ ...pristine, version }));
  });
  const newer = (await withVersion("999.0.0")).checks.find((c) => c.id === "version");
  assert.equal(newer.ok, false);
  assert.match(newer.fix, /Update the Bindwright plugin .* do not run \/bindwright:update/);
  for (const version of [undefined, "2.0"]) {
    const unread = (await withVersion(version)).checks.find((c) => c.id === "version");
    assert.equal(unread.ok, false);
    assert.match(unread.say, /names no version/);
  }
});

test("with the file tracker, a roadmap out of shape is named and a tidy one passes", needsPython, async () => {
  const withRoadmap = (text) => doctor(({ at }) => {
    const answers = JSON.parse(readFileSync(at(".bindwright/project.json"), "utf8"));
    answers.advanced.tracker = "file";
    writeFileSync(at(".bindwright/project.json"), JSON.stringify(answers));
    if (text !== null) writeFileSync(at("ROADMAP.md"), text);
  });
  const roadmap = async (text) => (await withRoadmap(text)).checks.find((c) => c.id === "roadmap");
  assert.equal((await roadmap(null)).ok, true);
  const tidy = "# Roadmap\n\nNext id: R4\n\n"
    + "## Now\n- R3 Checkout (branch feature/checkout)\n\n## Later\n- R1 Gift cards\n";
  assert.equal((await roadmap(tidy)).ok, true);
  const now = Array.from({ length: 6 }, (_, i) => `- R${i + 1} Item`).join("\n");
  const messy = `Next id: R3\n\n## Now\n${now}\n\n## Next\n- Saved carts\n- R2 Twice\n`;
  const bad = await roadmap(messy);
  assert.equal(bad.ok, false);
  assert.match(bad.say, /"- Saved carts" has no id; R2 is used twice; 6 items sit under Now/);
  assert.match(bad.say, /Next id R3 is not above every id in use/);
  // Mixed and CR-only line ends read as lines in both twins.
  assert.equal((await roadmap("Next id: R8\r\r\n## Now\r- R1 A\r\n## Later\r- R2 B\r")).ok, true);
  const crOnly = await roadmap("Next id: R2\r## Now\r- R2 A\r");
  assert.match(crOnly.say, /Next id R2 is not above every id in use/);
  const latin1 = await roadmap(Buffer.from("Next id: R2\n## Now\n- R1 Caf\xe9\n", "latin1"));
  assert.equal(latin1.ok, false);
  assert.match(latin1.say, /cannot be read/);
  // Unusual spaces read alike in both twins: trim() and its Python twin, never regex space classes.
  const shape = async (heading, item) => (await roadmap(`Next id: R2\n## Now${heading}\n${item}\n`)).ok;
  assert.equal(await shape("\uFEFF", "- Saved carts"), false);
  assert.equal(await shape("\u0085", "- Saved carts"), true);
  assert.equal(await shape("\u2028", "- Saved carts"), false);
  assert.equal(await shape("", "- R1 \uFEFFCheckout"), true);
  const long = await roadmap("Next id: R10000000000000001\n## Now\n- R1 A\n");
  assert.match(long.say, /the Next id line is missing/);
});

test("a staging folder that is a file is named, not a crash", needsPython, async () => {
  const report = await doctor(({ at }) => writeFileSync(at(STAGING.slice(0, -1)), "not a folder\n"));
  assert.deepEqual(failing(report), ["staged"]);
  assert.match(report.checks.find((c) => c.id === "staged").say, /cannot be read as a folder/);
});

test("answers saved before a key was added still pass the doctor", needsPython, async () => {
  const report = await doctor(({ at }) => {
    const answers = JSON.parse(readFileSync(at(".bindwright/project.json"), "utf8"));
    delete answers.advanced.trackerRepo;
    writeFileSync(at(".bindwright/project.json"), `${JSON.stringify(answers, null, 2)}\n`);
  });
  assert.equal(report.problems, 0, JSON.stringify(failing(report)));
});

// An old CLI is named for the guard hooks it would let fail open, and for the mods it cannot load.
// Each row: the scene, the session's agent name, and the text the finding holds (null: no finding).
const withMods = ({ config }) => mkdirSync(join(config, "mods", "session-facts"), { recursive: true });
const guardsAtHome = (also = () => {}) => (scene) => {
  const answers = JSON.parse(readFileSync(scene.at(".bindwright/project.json"), "utf8"));
  answers.advanced.hookLocation = "home";
  writeFileSync(scene.at(".bindwright/project.json"), `${JSON.stringify(answers, null, 2)}\n`);
  also(scene);
};
const pushGuardAtHome = guardsAtHome(({ config }) => {
  const guard = join(config, "hooks", "push-guard.py");
  mkdirSync(dirname(guard), { recursive: true });
  writeFileSync(guard, "");
  const hook = { type: "command", command: process.execPath, args: [guard.replaceAll("\\", "/")] };
  writeFileSync(join(config, "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [hook] }] } }));
});
const cliRows = [
  ["the repo's guards on a CLI before 2.1.295", () => {}, "2-1-294", /2\.1\.294, older than the 2\.1\.295 the guard/],
  ["the guards and a mod on a CLI before 2.1.287", withMods, "2-1-286", /guard hooks .*, and the 2\.1\.287 the mods/],
  ["the guards and a mod on 2.1.295", withMods, "2-1-295", null],
  ["an unknown CLI", withMods, null, null],
  ["no guards anywhere, a mod on 2.1.290", guardsAtHome(withMods), "2-1-290", null],
  ["the push guard in the config folder on 2.1.290", pushGuardAtHome, "2-1-290", /the 2\.1\.295 the guard hooks need/],
];

test("an old CLI is named for the guard hooks and the mods it fails", needsPython, async () => {
  for (const [name, change, version, says] of cliRows) {
    const report = await doctor(change, version ? `claude-code_${version}_agent` : "");
    const cli = report.checks.find((c) => c.id === "cli");
    assert.equal(cli.ok, says === null, name);
    if (says) assert.match(cli.say, says, name);
    if (says) assert.match(cli.fix, /Claude Desktop, update the app/, name);
  }
});

// The hooks check reads <config>/settings.json. Each row is one settings file:
// `ok` says whether the check passes, and `program` is the one it must name.
const absentProgram = join(tmpdir(), "no-such-tool-folder", "tool.exe");
const hooksJson = (hook) => JSON.stringify({
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", ...hook }] }] },
});
const hookRows = [
  ["no settings file", null, true],
  ["an exec-form hook whose program exists", hooksJson({ command: process.execPath, args: ["-e", ""] }), true],
  ["an exec-form hook whose absolute program is missing",
    hooksJson({ command: absentProgram, args: [] }), false, absentProgram],
  ["an exec-form hook whose bare name is not on PATH",
    hooksJson({ command: "no-such-tool", args: [] }), false, "no-such-tool"],
  ["a shell-form hook whose absolute program is missing",
    hooksJson({ command: `"${absentProgram}" --check` }), false, absentProgram],
  ["a shell-form hook that opens with a builtin is not judged",
    hooksJson({ command: 'cd "$CLAUDE_PROJECT_DIR" && npm test' }), true],
  ["a shell-form hook that opens with an assignment is not judged", hooksJson({ command: "FOO=1 tool" }), true],
  ["a shell-form hook run through sh -c is not judged", hooksJson({ command: 'sh -c "exit 0"' }), true],
  ["a shell-form hook with a variable in its program is not judged", hooksJson({ command: "$HOME/tool" }), true],
  ["settings without hooks", '{"model": "x"}', true],
  ["settings that are not JSON", "{", true],
];

for (const [name, text, ok, program] of hookRows) {
  test(`the hooks check: ${name}`, needsPython, async () => {
    const withSettings = ({ config }) => {
      if (text === null) return;
      mkdirSync(config, { recursive: true });
      writeFileSync(join(config, "settings.json"), text);
    };
    const hooks = (await doctor(withSettings)).checks.find((c) => c.id === "hooks");
    assert.equal(hooks.ok, ok, hooks.say);
    if (!ok) {
      assert.equal(hooks.say, `Some hooks start a program this computer does not have: ${program}. `
        + "Those hooks fail on every call.");
      assert.equal(hooks.fix,
        "Run /bindwright:setup again to reinstall them, or fix the paths in the settings file named.");
    }
  });
}
