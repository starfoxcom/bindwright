// engine/home.py skill-contracts builds a project's skill-check contracts and settles them in
// skill-contracts.json. Every case runs on a throwaway home folder, never the real one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeWithEnv, skip, withHome } from "./home-run.js";

const contracts = (dir, root, ...args) =>
  homeWithEnv({ CLAUDE_CONFIG_DIR: "" }, dir, "skill-contracts", root, ...args);
const contractsFile = (dir) => join(dir, ".claude", "skill-contracts.json");
const readContracts = (dir) => JSON.parse(readFileSync(contractsFile(dir), "utf8"));

// The project folder is named in mixed case, so the key is checked lowercase.
function project(dir, advanced) {
  const root = join(dir, "Demo-Project");
  mkdirSync(join(root, ".bindwright"), { recursive: true });
  writeFileSync(join(root, ".bindwright", "project.json"), JSON.stringify({ advanced }));
  return root;
}

function writeContracts(dir, data) {
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(contractsFile(dir), JSON.stringify(data));
}

test("a missing key reports missing, with only the steps its answers keep", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const r = contracts(dir, root);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.out.key, "demo-project");
    assert.equal(r.out.case, "missing");
    assert.equal(r.out.current, null);
    const names = r.out.steps["start-session"].map((step) => step.step);
    const has = (text) => names.some((name) => name.includes(text));
    assert.ok(!has("hand-off file"), "tracker=file step is gone");
    assert.ok(has("open items"), "tracker=github step is kept");
    assert.ok(has("how far behind"), "codeHost!=local step is kept");
    for (const steps of Object.values(r.out.steps)) {
      assert.ok(steps.every((step) => !("when" in step)), "when is left out of every kept step");
    }
    assert.equal(existsSync(contractsFile(dir)), false, "a check writes nothing");
  });
});

test("accept then check reports same, and keeps an unrelated key", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    writeContracts(dir, { other: { "close-session": [] } });
    const accepted = contracts(dir, root, "accept");
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(accepted.out.changed, true);
    assert.equal(contracts(dir, root).out.case, "same");
    assert.deepEqual(readContracts(dir).other, { "close-session": [] });
  });
});

test("decline on a missing key stores only _offered and _base, then checks as declined", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const declined = contracts(dir, root, "decline");
    assert.equal(declined.status, 0, declined.stderr);
    assert.equal(declined.out.case, "missing");
    assert.deepEqual(Object.keys(readContracts(dir)["demo-project"]), ["_offered", "_base"]);
    assert.equal(contracts(dir, root).out.case, "declined");
  });
});

test("decline keeps own steps; accept then replaces them and drops _offered", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const own = [{ step: "mine", match: "x", tools: ["Bash"] }];
    writeContracts(dir, { "demo-project": { "start-session": own } });
    assert.equal(contracts(dir, root).out.case, "differs");
    contracts(dir, root, "decline");
    const afterDecline = readContracts(dir)["demo-project"];
    // Kept as written, with the id it was lined up under.
    assert.deepEqual(afterDecline["start-session"].map(({ id, ...step }) => step), own);
    assert.equal(contracts(dir, root).out.case, "declined");
    const accepted = contracts(dir, root, "accept");
    assert.equal(accepted.out.case, "declined");
    const afterAccept = readContracts(dir)["demo-project"];
    assert.equal("_offered" in afterAccept, false);
    assert.equal(contracts(dir, root).out.case, "same");
  });
});

// The template as it was before its commit step counted a clean tree.
function olderTemplate(built) {
  const base = structuredClone(built);
  delete base["close-session"].find((step) => step.id === "commit").orCleanTree;
  return base;
}

test("a key kept before ids keeps its own hand-off file and takes the template's change", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "file" });
    const base = olderTemplate(contracts(dir, root).out.steps);
    const own = structuredClone(base);
    for (const steps of Object.values(own)) {
      for (const step of steps) delete step.id;
      Object.assign(steps.find((step) => step.step.includes("hand-off")), {
        step: "the hand-off file (docs/session-context/CONTEXT_<date>.md)", match: "session-context",
      });
    }
    // Declined then, so "_offered" stands in for the base: it carries no ids either.
    const offered = structuredClone(base);
    for (const steps of Object.values(offered)) for (const step of steps) delete step.id;
    writeContracts(dir, { "demo-project": { ...own, _offered: offered } });
    const r = contracts(dir, root);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.out.case, "merged");
    assert.deepEqual(r.out.conflicts, []);
    const close = r.out.steps["close-session"];
    assert.equal(close.find((step) => step.id === "commit").orCleanTree, true);
    // The renamed hand-off steps match no template label, so each stays the project's own.
    for (const steps of Object.values(r.out.steps)) {
      const handOff = steps.filter((step) => step.step.includes("hand-off"));
      assert.deepEqual(handOff.map((step) => step.match), ["session-context"]);
    }
    contracts(dir, root, "accept");
    assert.equal(contracts(dir, root).out.case, "same");
  });
});

test("a field both sides changed is listed; a project's own steps and removals stay", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const base = olderTemplate(contracts(dir, root).out.steps);
    base["start-session"].find((step) => step.id === "git-status").match = "git st";
    const own = structuredClone(base);
    own["start-session"] = own["start-session"].filter((step) => step.id !== "recent-history");
    own["start-session"].find((step) => step.id === "git-status").match = "git status -sb";
    own["start-session"].push({ id: "tests", step: "the tests", match: "npm test" });
    writeContracts(dir, { "demo-project": { ...own, _base: base } });
    const r = contracts(dir, root);
    assert.equal(r.out.case, "differs");
    assert.deepEqual(r.out.conflicts, [{ skill: "start-session", step: "git-status", field: "match" }]);
    const start = r.out.steps["start-session"];
    assert.equal(start.find((step) => step.id === "git-status").match, "git status");
    assert.deepEqual(start.map((step) => step.id).filter((id) => ["recent-history", "tests"].includes(id)),
      ["tests"]);
    assert.equal(r.out.steps["close-session"].find((step) => step.id === "commit").orCleanTree, true);
    contracts(dir, root, "decline");
    assert.equal(readContracts(dir)["demo-project"]["start-session"].find(
      (step) => step.id === "git-status").match, "git status -sb");
    assert.notEqual(contracts(dir, root).out.case, "differs", "a no is not asked again");
  });
});

test("steps without ids line up by label, lose a step the template drops, and keep an id", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const base = olderTemplate(contracts(dir, root).out.steps);
    base["start-session"].push({ id: "old-step", step: "an old step", match: "old" });
    const own = structuredClone(base);
    for (const steps of Object.values(own)) for (const step of steps) delete step.id;
    writeContracts(dir, { "demo-project": { ...own, _base: base } });
    const r = contracts(dir, root);
    assert.equal(r.out.case, "merged");
    assert.deepEqual(r.out.conflicts, []);
    assert.ok(!r.out.steps["start-session"].some((step) => step.id === "old-step"));
    assert.ok(Object.values(r.out.steps).flat().every((step) => typeof step.id === "string"));
    contracts(dir, root, "accept");
    assert.equal(contracts(dir, root).out.case, "same");
  });
});

test("a key from before ids merges even where the template relabelled a step", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const offered = olderTemplate(contracts(dir, root).out.steps);
    for (const steps of Object.values(offered)) for (const step of steps) delete step.id;
    offered["start-session"].find((step) => step.step === "git status").step = "the git status";
    // The project dropped a step, so its list is shorter than the steps it turned down.
    const own = structuredClone(offered);
    own["start-session"] = own["start-session"].filter((step) => !step.step.includes("recent history"));
    writeContracts(dir, { "demo-project": { ...own, _offered: offered } });
    const r = contracts(dir, root);
    assert.equal(r.out.case, "merged");
    assert.deepEqual(r.out.conflicts, []);
    const labels = r.out.steps["start-session"].map((step) => step.step);
    assert.ok(labels.includes("git status") && !labels.includes("the git status"));
    assert.ok(!labels.some((label) => label.includes("recent history")));
  });
});

test("a step without an id lines up by its label wherever it sits", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const built = contracts(dir, root).out.steps;
    const commit = { ...built["close-session"].find((step) => step.id === "commit") };
    delete commit.id;
    delete commit.orCleanTree;
    const status = { step: "git status", match: "git status", tools: ["Bash", "PowerShell"] };
    writeContracts(dir, { "demo-project": { ...built, "close-session": [commit, status],
      _offered: { ...built, "close-session": [status, commit] } } });
    const r = contracts(dir, root);
    assert.equal(r.out.case, "merged");
    const close = r.out.steps["close-session"];
    // The flag reaches the commit step alone; the untouched git status step follows its removal.
    assert.deepEqual(close.map((step) => [step.step, step.orCleanTree]), [["a commit", true]]);
  });
});

test("an id a step already holds is never given out again, so every own step stays", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const base = olderTemplate(contracts(dir, root).out.steps);
    const own = structuredClone(base);
    const close = own["close-session"];
    // An id an earlier write gave out, a step added by hand after it, and a copy of the commit
    // step that kept its label but not its id.
    const copy = { ...close.find((step) => step.id === "commit"), match: "git commit -S" };
    delete copy.id;
    close.splice(1, 0, { step: "lint", match: "lint" }, { id: "own 2", step: "the tests", match: "test" });
    close.push(copy);
    writeContracts(dir, { "demo-project": { ...own, _base: base } });
    const r = contracts(dir, root);
    assert.equal(r.out.case, "merged");
    assert.deepEqual(r.out.conflicts, []);
    const merged = r.out.steps["close-session"];
    assert.equal(new Set(merged.map((step) => step.id)).size, merged.length);
    for (const label of ["lint", "the tests"]) assert.ok(merged.some((step) => step.step === label), label);
    assert.equal(merged.find((step) => step.id === "commit").orCleanTree, true);
    assert.equal(merged.find((step) => step.match === "git commit -S").orCleanTree, undefined);
  });
});

test("a no writes a key's steps with ids, so the next template change still merges", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const offered = olderTemplate(contracts(dir, root).out.steps);
    offered["start-session"] = offered["start-session"].filter((step) => step.id !== "open-prs");
    for (const steps of Object.values(offered)) for (const step of steps) delete step.id;
    const own = structuredClone(offered);
    own["start-session"].find((step) => step.step === "git status").match = "git status -sb";
    writeContracts(dir, { "demo-project": { ...own, _offered: offered } });
    assert.equal(contracts(dir, root).out.case, "merged");
    contracts(dir, root, "decline");
    const stored = readContracts(dir)["demo-project"];
    assert.ok(stored["start-session"].every((step) => typeof step.id === "string"));
    // The template changes again: the stored base is set back to before the clean-tree flag.
    stored._base = olderTemplate(stored._base);
    writeContracts(dir, { "demo-project": stored });
    const r = contracts(dir, root);
    assert.equal(r.out.case, "merged");
    assert.equal(r.out.steps["start-session"].find((step) => step.id === "git-status").match, "git status -sb");
    assert.equal(r.out.steps["close-session"].find((step) => step.id === "commit").orCleanTree, true);
  });
});

test("a step both sides added under one id merges field by field", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const base = olderTemplate(contracts(dir, root).out.steps);
    base["start-session"] = base["start-session"].filter((step) => step.id !== "open-prs");
    const own = structuredClone(base);
    own["start-session"].push({ id: "open-prs", step: "the open PRs (gh pr list)", match: "gh pr ls" });
    writeContracts(dir, { "demo-project": { ...own, _base: base } });
    const r = contracts(dir, root);
    assert.equal(r.out.case, "differs");
    assert.deepEqual(r.out.conflicts.filter((c) => c.step === "open-prs"),
      [{ skill: "start-session", step: "open-prs", field: "match" }]);
  });
});

test("a step the project added never takes a dropped template step's change", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const base = olderTemplate(contracts(dir, root).out.steps);
    const own = { ...structuredClone(base), "close-session": [{ step: "the tests", match: "npm test" }] };
    writeContracts(dir, { "demo-project": { ...own, _base: base } });
    const r = contracts(dir, root);
    assert.equal(r.out.steps["close-session"].find((step) => step.step === "the tests").orCleanTree, undefined);
    assert.deepEqual(r.out.conflicts, [{ skill: "close-session", step: "commit", field: null }]);
  });
});

test("steps in another order are the same contract", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    const own = contracts(dir, root).out.steps;
    for (const steps of Object.values(own)) steps.reverse();
    writeContracts(dir, { "demo-project": own });
    assert.equal(contracts(dir, root).out.case, "same");
  });
});

test("an entry holding something other than lists of steps is refused", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    for (const entry of [{ "start-session": "git status" }, { "start-session": [{ id: ["a"], step: "x" }] },
      { "start-session": [], _offered: { "start-session": [{ step: { label: "x" } }] } }]) {
      writeContracts(dir, { "demo-project": entry });
      const r = contracts(dir, root);
      assert.equal(r.status, 1);
      assert.match(r.out.error, /lists of steps/);
    }
  });
});

test("CLAUDE_CONFIG_DIR routes the contracts file; the home folder keeps none", { skip }, () => {
  withHome((dir) => {
    withHome((configDir) => {
      const root = project(dir, { tracker: "file" });
      const env = { CLAUDE_CONFIG_DIR: configDir };
      const r = homeWithEnv(env, dir, "skill-contracts", root, "accept");
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.out.file, join(configDir, "skill-contracts.json"));
      assert.equal(existsSync(join(configDir, "skill-contracts.json")), true);
      assert.equal(existsSync(contractsFile(dir)), false);
    });
  });
});

test("answers read as the engine binds them: a removed tool counts as custom", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github", codeResearch: "serena" });
    const r = contracts(dir, root);
    assert.equal(r.status, 0, r.stderr);
    const names = Object.values(r.out.steps).flat().map((step) => step.step);
    assert.ok(names.some((name) => name.includes("code-research count")), "the count step is kept");
  });
});

test("a non-JSON contracts file and a bad argument are refused, file kept", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "github" });
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(contractsFile(dir), "{not json");
    const broken = contracts(dir, root, "accept");
    assert.equal(broken.status, 1);
    assert.match(broken.out.error, /skill-contracts\.json/);
    const badArgument = contracts(dir, root, "maybe");
    assert.equal(badArgument.status, 1);
    assert.equal(readFileSync(contractsFile(dir), "utf8"), "{not json");
  });
});

// skill-check tests each step's match against a successful tool call's input as JSON.
test("the new hand-off step counts a written or moved hand-off, never a read", { skip }, () => {
  withHome((dir) => {
    const root = project(dir, { tracker: "file" });
    const r = contracts(dir, root);
    assert.equal(r.status, 0, r.stderr);
    const step = r.out.steps["close-session"].find((s) => s.step.includes("hand-off"));
    const counts = (tool, input) =>
      step.tools.includes(tool) && new RegExp(step.match, "i").test(JSON.stringify(input));
    const name = (time) => `P-CONTEXT_2026-12-16_${time}.md`;
    const rows = [
      ["Write of the new file", "Write", { file_path: `C:/repo/${name("11-06")}`, content: "x" }, true],
      ["git mv of the last one", "Bash", { command: `git mv ${name("09-42")} ${name("11-06")}` }, true],
      ["Rename-Item", "PowerShell", { command: `Rename-Item ${name("09-42")} ${name("11-06")}` }, true],
      ["a redirect into the new file", "Bash", { command: `cat ${name("09-42")} > ${name("11-06")}` }, true],
      ["a cat of the last one", "Bash", { command: `cat ${name("09-42")}` }, false],
      ["an ls of the hand-offs", "Bash", { command: `ls ${name("09-42")} ${name("11-06")}` }, false],
      ["a Read of the last one", "Read", { file_path: `C:/repo/${name("09-42")}` }, false],
    ];
    for (const [label, tool, input, want] of rows) assert.equal(counts(tool, input), want, label);
  });
});
