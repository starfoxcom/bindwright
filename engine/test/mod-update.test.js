// engine/home.py mod-status and update-mod keep an installed mod current with the shipped one and keep
// the user's edits. Every case runs on a throwaway home folder, never the real one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { engine, home, skip, withHome } from "./home-run.js";

// A mod folder as the plugin ships it: a manifest plus the given files, by relative path.
function shipMod(dir, files) {
  const mod = join(dir, "pack", "usage-guard");
  for (const [rel, text] of Object.entries({ ".claude-plugin/plugin.json": "{}", ...files })) {
    mkdirSync(dirname(join(mod, rel)), { recursive: true });
    writeFileSync(join(mod, rel), text);
  }
  return mod;
}

const modStatus = (dir, mod) => home(dir, "mod-status", mod).out;
const updateMod = (dir, mod, ...flags) => home(dir, "update-mod", mod, ...flags);
const recordPath = (installed) => join(installed, ".bindwright-installed.json");

test("an installed mod reads back as current, and a mod never installed as missing", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/rules.ts": "v1", "user-files.json": '{"paths": []}' });
    assert.equal(modStatus(dir, mod).state, "missing");
    const installed = home(dir, "add-mod", mod).out.installed;
    const record = JSON.parse(readFileSync(recordPath(installed), "utf8"));
    assert.deepEqual(Object.keys(record.sha256), [".claude-plugin/plugin.json", "hooks/rules.ts", "user-files.json"]);
    assert.deepEqual(modStatus(dir, mod),
      { installed, state: "current", files: {}, version: null, shipped_version: null });
  });
});

test("mod-status names the installed version and the shipped one", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { ".claude-plugin/plugin.json": '{"version": "1.2.0"}', "hooks/rules.ts": "v1" });
    assert.equal(modStatus(dir, mod).version, null, "nothing installed yet");
    const installed = home(dir, "add-mod", mod).out.installed;
    writeFileSync(join(mod, ".claude-plugin", "plugin.json"), '{"version": "1.3.0"}');
    const status = modStatus(dir, mod);
    assert.equal(status.version, "1.2.0");
    assert.equal(status.shipped_version, "1.3.0");
    assert.equal(updateMod(dir, mod).out.version, "1.2.0", "update-mod reports the version it replaced");
    assert.equal(modStatus(dir, mod).version, "1.3.0");
    writeFileSync(join(installed, ".claude-plugin", "plugin.json"), "not json");
    assert.equal(modStatus(dir, mod).version, null, "an unreadable manifest names no version");
  });
});

test("leftover files never make a mod at the shipped version ask, and a new shipped text still does", { skip }, () => {
  withHome((dir) => {
    const shipped = { ".claude-plugin/plugin.json": '{"version": "1.2.0"}', "hooks/rules.ts": "v1" };
    const mod = shipMod(dir, { ...shipped, "tests/a.test.ts": "t", "tests/b.test.ts": "t" });
    const installed = home(dir, "add-mod", mod).out.installed;
    // The mod no longer ships its tests; one of the installed copies differs from what was installed.
    rmSync(join(mod, "tests"), { recursive: true });
    writeFileSync(join(installed, "tests", "a.test.ts"), "changed");
    const status = modStatus(dir, mod);
    assert.deepEqual([status.state, status.files], ["current", {}]);
    // A record behind the files is one an update stopped part-way left: the next one still has to write it.
    const record = JSON.parse(readFileSync(recordPath(installed), "utf8"));
    const behind = { sha256: { ...record.sha256, "hooks/rules.ts": "0".repeat(64) } };
    writeFileSync(recordPath(installed), JSON.stringify(behind));
    assert.notEqual(modStatus(dir, mod).state, "current");
    writeFileSync(recordPath(installed), JSON.stringify(record));
    rmSync(join(installed, "hooks", "rules.ts"));
    assert.equal(modStatus(dir, mod).files["hooks/rules.ts"], "add", "a deleted file comes back");
    writeFileSync(join(installed, "hooks", "rules.ts"), "mine");
    writeFileSync(join(mod, "hooks", "rules.ts"), "v1 again");
    const edited = modStatus(dir, mod);
    assert.deepEqual([edited.state, edited.files["hooks/rules.ts"]], ["edited", "edited"]);
  });
});

test("a copy newer than the shipped one reads as newer, and update-mod leaves it as it is", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { ".claude-plugin/plugin.json": '{"version": "1.10.0"}', "hooks/rules.ts": "v2" });
    const installed = home(dir, "add-mod", mod).out.installed;
    rmSync(join(mod, "hooks", "rules.ts"));
    writeFileSync(join(mod, ".claude-plugin", "plugin.json"), '{"version": "1.9.0"}');
    writeFileSync(join(mod, "hooks", "old.ts"), "v1");
    const status = modStatus(dir, mod);
    assert.deepEqual([status.state, status.files], ["newer", {}]);
    const r = updateMod(dir, mod).out;
    assert.deepEqual([r.updated, r.removed], [[], []]);
    assert.equal(readFileSync(join(installed, "hooks", "rules.ts"), "utf8"), "v2");
    assert.ok(!existsSync(join(installed, "hooks", "old.ts")));
    // A copy that may be half-written reads by its files, so an update can make it whole again.
    writeFileSync(join(installed, ".bindwright-reload.json"), "[]");
    assert.equal(modStatus(dir, mod).state, "older", "an update stopped part-way");
    rmSync(join(installed, ".bindwright-reload.json"));
    const record = readFileSync(recordPath(installed));
    rmSync(recordPath(installed));
    assert.equal(modStatus(dir, mod).state, "unrecorded", "a copy with no install record");
    writeFileSync(recordPath(installed), record);
    writeFileSync(join(mod, ".claude-plugin", "plugin.json"), '{"version": "1.10.0-beta"}');
    assert.notEqual(modStatus(dir, mod).state, "newer", "a version that is not plain X.Y.Z is never newer");
  });
});

test("a changed shipped file makes the installed copy older, and update-mod replaces it", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/rules.ts": "v1" });
    const installed = home(dir, "add-mod", mod).out.installed;
    writeFileSync(join(mod, "hooks", "rules.ts"), "v2");
    assert.deepEqual(modStatus(dir, mod).files, { "hooks/rules.ts": "replace" });
    assert.equal(modStatus(dir, mod).state, "older");
    const r = updateMod(dir, mod);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.out.updated, ["hooks/rules.ts"]);
    assert.equal(readFileSync(join(installed, "hooks", "rules.ts"), "utf8"), "v2");
    assert.equal(modStatus(dir, mod).state, "current");
  });
});

// An installed mod whose hooks.json names register.ts, which imports work.ts.
function installEntryMod(dir) {
  const mod = shipMod(dir, { "hooks/hooks.json": '{ "modules": ["./register.ts"] }',
    "hooks/register.ts": "import './work.ts'\nexport {}\n", "hooks/work.ts": "v1" });
  const installed = home(dir, "add-mod", mod).out.installed;
  return { mod, installed, entry: join(installed, "hooks", "register.ts") };
}

const isRewritten = (entry) => readFileSync(entry, "utf8").includes("\r\n");

// A session that watches only a mod's entry modules reloads the mod when their bytes change.
test("an update that leaves the entry module alone still changes its bytes, so open sessions reload", { skip }, () => {
  withHome((dir) => {
    const { mod, entry } = installEntryMod(dir);
    const asShipped = readFileSync(entry);
    writeFileSync(join(mod, "hooks", "work.ts"), "v2");
    assert.deepEqual(updateMod(dir, mod).out.updated, ["hooks/work.ts"]);
    const flipped = readFileSync(entry);
    assert.notDeepEqual(flipped, asShipped, "the entry's bytes changed");
    assert.equal(flipped.toString().replaceAll("\r\n", "\n"), asShipped.toString(), "its text did not");
    assert.equal(modStatus(dir, mod).state, "current");
    writeFileSync(join(mod, "hooks", "work.ts"), "v3");
    updateMod(dir, mod);
    assert.notDeepEqual(readFileSync(entry), flipped, "every update changes the bytes again");
    writeFileSync(join(mod, "hooks", "register.ts"), "export {}\n");
    assert.ok(updateMod(dir, mod).out.updated.includes("hooks/register.ts"));
    assert.equal(readFileSync(entry, "utf8"), "export {}\n", "a changed entry lands as shipped");
  });
});

test("an update that adds an entry module still rewrites the one the sessions loaded", { skip }, () => {
  withHome((dir) => {
    const { mod, entry } = installEntryMod(dir);
    writeFileSync(join(mod, "hooks", "hooks.json"), '{ "modules": ["./register.ts", "./extra.ts"] }');
    writeFileSync(join(mod, "hooks", "extra.ts"), "export {}\n");
    assert.equal(updateMod(dir, mod).status, 0);
    assert.ok(isRewritten(entry));
  });
});

test("an update stopped before its reload reads as older, and the next one rewrites the entry", { skip }, () => {
  withHome((dir) => {
    const { mod, installed, entry } = installEntryMod(dir);
    const marker = join(installed, ".bindwright-reload.json");
    writeFileSync(marker, '["hooks/register.ts"]');
    assert.deepEqual(modStatus(dir, mod).state, "older");
    assert.deepEqual(modStatus(dir, mod).files, {});
    assert.deepEqual(updateMod(dir, mod).out.not_reloaded, []);
    assert.ok(isRewritten(entry));
    assert.equal(existsSync(marker), false);
    assert.equal(modStatus(dir, mod).state, "current");
    // Stopped again with only a user's edit left to offer: the leftover marker still owes the rewrite.
    writeFileSync(join(installed, "hooks", "work.ts"), "mine");
    writeFileSync(join(mod, "hooks", "work.ts"), "v2");
    writeFileSync(marker, '["hooks/register.ts"]');
    assert.deepEqual(updateMod(dir, mod).out.kept, ["hooks/work.ts"]);
    assert.equal(isRewritten(entry), false, "rewritten back from CRLF");
    assert.equal(existsSync(marker), false);
  });
});

test("an entry that cannot be rewritten is named, and the update still lands", { skip }, () => {
  withHome((dir) => {
    const { mod, installed, entry } = installEntryMod(dir);
    mkdirSync(entry + ".tmp");
    writeFileSync(join(mod, "hooks", "work.ts"), "v2");
    const r = updateMod(dir, mod);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.out.updated, ["hooks/work.ts"]);
    assert.deepEqual(r.out.not_reloaded, ["hooks/register.ts"]);
    assert.equal(readFileSync(join(installed, "hooks", "work.ts"), "utf8"), "v2");
    assert.equal(modStatus(dir, mod).state, "current");
  });
});

test("update-mod keeps an edited file and sets the shipped text beside it as .new", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/rules.ts": "v1" });
    const installed = home(dir, "add-mod", mod).out.installed;
    const rules = join(installed, "hooks", "rules.ts");
    writeFileSync(rules, "mine");
    assert.equal(modStatus(dir, mod).state, "current", "an edit with nothing newer shipped");
    writeFileSync(join(mod, "hooks", "rules.ts"), "v2");
    assert.equal(modStatus(dir, mod).state, "edited");
    const r = updateMod(dir, mod);
    assert.deepEqual(r.out.kept, ["hooks/rules.ts"]);
    assert.deepEqual(r.out.updated, []);
    assert.equal(readFileSync(rules, "utf8"), "mine");
    assert.equal(readFileSync(rules + ".new", "utf8"), "v2");
    assert.equal(modStatus(dir, mod).state, "current", "the offered text is not offered again");
    writeFileSync(join(mod, "hooks", "rules.ts"), "v3");
    assert.equal(modStatus(dir, mod).state, "edited", "a newer shipped text is offered");
  });
});

test("a dropped file the user never edited is removed, and a dropped edited one stays", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/old.ts": "old", "hooks/kept.ts": "kept" });
    const installed = home(dir, "add-mod", mod).out.installed;
    writeFileSync(join(installed, "hooks", "kept.ts"), "mine");
    rmSync(join(mod, "hooks", "old.ts"));
    rmSync(join(mod, "hooks", "kept.ts"));
    assert.deepEqual(modStatus(dir, mod).files, { "hooks/old.ts": "remove", "hooks/kept.ts": "edited" });
    const r = updateMod(dir, mod);
    assert.deepEqual(r.out.removed, ["hooks/old.ts"]);
    assert.deepEqual(r.out.kept, []);
    assert.equal(existsSync(join(installed, "hooks", "old.ts")), false);
    assert.equal(readFileSync(join(installed, "hooks", "kept.ts"), "utf8"), "mine");
    assert.equal(modStatus(dir, mod).state, "current");
  });
});

test("an update stopped between writing a file and recording it is finished by the next one", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/rules.ts": "v1" });
    const installed = home(dir, "add-mod", mod).out.installed;
    const rules = join(installed, "hooks", "rules.ts");
    // The shipped v2 and a new file reached the disk, but the record still holds v1 and lacks the new file.
    writeFileSync(join(mod, "hooks", "rules.ts"), "v2");
    writeFileSync(rules, "v2");
    writeFileSync(join(mod, "hooks", "extra.ts"), "x");
    writeFileSync(join(installed, "hooks", "extra.ts"), "x");
    assert.deepEqual(modStatus(dir, mod),
      { installed, state: "older", files: {}, version: null, shipped_version: null });
    const r = updateMod(dir, mod);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.out.updated, []);
    assert.equal(modStatus(dir, mod).state, "current");
    writeFileSync(join(mod, "hooks", "rules.ts"), "v3");
    const files = modStatus(dir, mod).files;
    assert.deepEqual(files, { "hooks/rules.ts": "replace" }, "the unedited file is not taken for an edit");
  });
});

test("a user list updates while unedited, gets a .new once edited, and is kept with no record", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/rules.ts": "v1", "user-files.json": '{"paths": ["hooks/rules.ts"]}' });
    const installed = home(dir, "add-mod", mod).out.installed;
    const rules = join(installed, "hooks", "rules.ts");
    const ship = (text) => writeFileSync(join(mod, "hooks", "rules.ts"), text);
    ship("v2");
    assert.deepEqual(updateMod(dir, mod).out.updated, ["hooks/rules.ts"]);
    assert.equal(readFileSync(rules, "utf8"), "v2");
    writeFileSync(rules, "mine");
    ship("v3");
    assert.deepEqual(updateMod(dir, mod).out.kept, ["hooks/rules.ts"]);
    assert.equal(readFileSync(rules, "utf8"), "mine");
    assert.equal(readFileSync(rules + ".new", "utf8"), "v3");
    rmSync(recordPath(installed));
    ship("v4");
    assert.deepEqual(modStatus(dir, mod).files, { "hooks/rules.ts": "edited" });
    assert.deepEqual(updateMod(dir, mod, "--adopt").out.kept, ["hooks/rules.ts"]);
    assert.equal(readFileSync(rules, "utf8"), "mine");
    assert.equal(readFileSync(rules + ".new", "utf8"), "v4");
  });
});

test("a record key outside the mod folder is refused before anything is removed", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/rules.ts": "v1" });
    const installed = home(dir, "add-mod", mod).out.installed;
    const outside = join(dir, "outside.txt");
    writeFileSync(outside, "keep");
    const hash = createHash("sha256").update("keep").digest("hex");
    for (const key of ["../../outside.txt", outside.replaceAll("\\", "/"), "hooks\\rules.ts", "hooks//rules.ts"]) {
      writeFileSync(recordPath(installed), JSON.stringify({ sha256: { [key]: hash } }));
      const r = updateMod(dir, mod);
      assert.equal(r.status, 1, key);
      assert.match(r.out.error, /Not an install record/, key);
    }
    assert.equal(readFileSync(outside, "utf8"), "keep");
  });
});

test("every shipped mod that keeps a rules.ts list names it as the user's", () => {
  const mods = join(engine, "..", "_core", "global-template", "mods");
  for (const name of readdirSync(mods)) {
    if (!existsSync(join(mods, name, "hooks", "rules.ts"))) continue;
    const listed = JSON.parse(readFileSync(join(mods, name, "user-files.json"), "utf8")).paths;
    assert.ok(listed.includes("hooks/rules.ts"), name);
  }
});

test("an unrecorded copy is left alone until --adopt, which replaces it and writes the record", { skip }, () => {
  withHome((dir) => {
    const mod = shipMod(dir, { "hooks/rules.ts": "v1" });
    const installed = home(dir, "add-mod", mod).out.installed;
    rmSync(recordPath(installed));
    assert.deepEqual(modStatus(dir, mod),
      { installed, state: "unrecorded", files: {}, version: null, shipped_version: null });
    writeFileSync(join(mod, "hooks", "rules.ts"), "v2");
    assert.equal(modStatus(dir, mod).state, "unrecorded");
    assert.deepEqual(modStatus(dir, mod).files, { "hooks/rules.ts": "replace" });
    assert.deepEqual(updateMod(dir, mod).out.updated, []);
    assert.equal(readFileSync(join(installed, "hooks", "rules.ts"), "utf8"), "v1");
    assert.equal(existsSync(recordPath(installed)), false);
    assert.deepEqual(updateMod(dir, mod, "--adopt").out.updated, ["hooks/rules.ts"]);
    assert.equal(readFileSync(join(installed, "hooks", "rules.ts"), "utf8"), "v2");
    assert.equal(existsSync(recordPath(installed)), true);
    assert.equal(modStatus(dir, mod).state, "current");
  });
});
