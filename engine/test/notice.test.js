// The plugin's start-session notice (helper/hooks/notice.mjs): what it says,
// that it says it at most once a day per repo, asks the network at most once
// a day, and stays quiet offline. The last case runs the script from a fresh
// helper pack, as /start-session does.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  countsFailedAtOf, findRepo, hookShownToday, notice, older, pinnedVersion,
} from "../../helper/hooks/notice.mjs";
import { python } from "./python.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// A temp folder with a set-up repo at its `repo/` (files from `version`), a
// cache path, and `ask`, the notice for plugin 1.4.0 on a given day.
function scene(version) {
  const root = mkdtempSync(join(tmpdir(), "bw-notice-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, ".bindwright"));
  writeFileSync(join(repo, ".bindwright", "pristine.json"), JSON.stringify({ version, year: 2026, files: {} }));
  const cacheFile = join(root, "config", "bindwright", "notice.json");
  const ask = (today, fetchLatest, cwd = repo) =>
    notice({ cwd, today, cacheFile, pluginVersion: "1.4.0", fetchLatest });
  return { root, repo, cacheFile, ask };
}

// A fetch stand-in that counts its calls.
function latest(version) {
  const f = async () => {
    f.calls += 1;
    if (version instanceof Error) throw version;
    return version;
  };
  f.calls = 0;
  return f;
}

test("versions compare by number, and unreadable ones never count as older", () => {
  assert.equal(older("1.4.0", "1.10.0"), true);
  assert.equal(older("v1.4.0", "1.4.1"), true);
  assert.equal(older("1.4.0", "1.4.0"), false);
  assert.equal(older("2.0.0", "1.9.9"), false);
  for (const bad of [null, undefined, "", "1.4", "next"]) {
    assert.equal(older(bad, "1.0.0"), false);
    assert.equal(older("1.0.0", bad), false);
  }
});

test("the repo is found from a subfolder, and the search stops at a git root", () => {
  const s = scene("1.0.0");
  try {
    mkdirSync(join(s.repo, "src", "deep"), { recursive: true });
    assert.equal(findRepo(join(s.repo, "src", "deep")), s.repo);
    const plain = join(s.repo, "vendor", "lib");
    mkdirSync(join(plain, ".git"), { recursive: true });
    assert.equal(findRepo(plain), null);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a repo behind the plugin hears about /bindwright:update once a day", async () => {
  const s = scene("1.3.0");
  try {
    const same = latest("1.4.0");
    assert.match(await s.ask("2026-10-31", same), /from 1\.3\.0 and the plugin is 1\.4\.0: \/bindwright:update/);
    assert.equal(await s.ask("2026-10-31", same), null);
    assert.match(await s.ask("2026-11-01", same), /\/bindwright:update/);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a newer plugin is announced outside any repo too", async () => {
  const s = scene("1.4.0");
  try {
    const text = await s.ask("2026-10-31", latest("1.5.0"), s.root);
    assert.equal(text, "Bindwright 1.5.0 is out; this machine has 1.4.0. Update the plugin with /plugin.");
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a version the update-notice hook announced today is left out, any other still shows", async () => {
  const s = scene("1.3.0");
  try {
    const args = { cwd: s.repo, today: "2026-10-31", cacheFile: s.cacheFile, pluginVersion: "1.4.0" };
    const marked = [];
    const markShown = (v) => marked.push(v);
    const shown = await notice({ ...args, fetchLatest: latest("1.5.0"), hookShown: (v) => v === "1.5.0", markShown });
    assert.doesNotMatch(shown, /is out/);
    assert.match(shown, /from 1\.3\.0 and the plugin is 1\.4\.0/);
    const later = { ...args, today: "2026-11-01", hookShown: (v) => v === "1.5.0", markShown };
    assert.match(await notice({ ...later, fetchLatest: latest("1.6.0") }), /1\.6\.0 is out/);
    assert.deepEqual(marked, ["1.6.0"], "only the announcement this notice made is recorded for the hook");
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("the hook's record counts only for today's announcement of that exact version", () => {
  const config = mkdtempSync(join(tmpdir(), "bw-hookshown-"));
  try {
    const today = new Date().toLocaleDateString("en-CA");
    mkdirSync(join(config, "bindwright"));
    const shown = { "bindwright@1.5.0": today, "bindwright@1.4.9": "2000-01-01" };
    writeFileSync(join(config, "bindwright", "update-notice.json"), JSON.stringify({ shown }));
    assert.equal(hookShownToday(config, "1.5.0"), true);
    assert.equal(hookShownToday(config, "1.4.9"), false, "shown on another day");
    assert.equal(hookShownToday(config, "1.6.0"), false, "another version");
    assert.equal(hookShownToday(config, null), false, "no latest known");
    assert.equal(hookShownToday(join(config, "missing"), "1.5.0"), false, "no record");
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
});

test("the latest version is Bindwright's pin in the marketplace file", () => {
  const market = (plugins) => JSON.stringify({ name: "wrights", plugins });
  const both = [{ name: "findwright", version: "2.7.0" }, { name: "bindwright", version: "8.8.0" }];
  const cases = [
    ["Bindwright's pin", market(both), "8.8.0"],
    ["a v prefix", market([{ name: "bindwright", version: "v8.8.0" }]), "8.8.0"],
    ["no Bindwright entry", market([{ name: "findwright", version: "2.7.0" }]), null],
    ["a version that is not x.y.z", market([{ name: "bindwright", version: "8.8.0\nlatest" }]), null],
    ["plugins not a list", JSON.stringify({ plugins: { bindwright: "8.8.0" } }), null],
    ["not JSON", "8.8.0", null],
  ];
  for (const [name, text, want] of cases) assert.equal(pinnedVersion(text), want, name);
});

test("the network is asked at most once a day, and nothing up to date says anything", async () => {
  const s = scene("1.4.0");
  try {
    const fetchLatest = latest("1.4.0");
    assert.equal(await s.ask("2026-10-31", fetchLatest), null);
    assert.equal(await s.ask("2026-10-31", fetchLatest), null);
    assert.equal(fetchLatest.calls, 1);
    await s.ask("2026-11-01", fetchLatest);
    assert.equal(fetchLatest.calls, 2);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("offline is quiet, and keeps what the last check found", async () => {
  const s = scene("1.4.0");
  try {
    const offline = latest(new Error("ENOTFOUND"));
    assert.equal(await s.ask("2026-10-31", offline), null);
    assert.equal(offline.calls, 1);
    // Online yesterday found 1.5.0: an offline day still knows it.
    writeFileSync(s.cacheFile, JSON.stringify({ checked: "2026-11-01", latest: "1.5.0", shown: {} }));
    assert.match(await s.ask("2026-11-02", offline), /1\.5\.0 is out/);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a damaged cache is replaced instead of breaking the notice", async () => {
  const s = scene("1.3.0");
  try {
    mkdirSync(dirname(s.cacheFile), { recursive: true });
    for (const damaged of ["not json", JSON.stringify({ shown: 5 }), "null"]) {
      writeFileSync(s.cacheFile, damaged);
      assert.match(await s.ask("2026-10-31", latest(null)), /\/bindwright:update/, damaged);
      assert.equal(JSON.parse(readFileSync(s.cacheFile, "utf8")).shown[s.repo], "2026-10-31");
    }
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a cache folder the session cannot write still lets the notice out", async () => {
  const s = scene("1.0.0");
  try {
    // A file where the cache folder belongs makes every write fail, as a sandboxed shell does.
    writeFileSync(join(s.root, "config"), "");
    const text = await s.ask("2026-10-31", latest(null));
    assert.match(text, /from 1\.0\.0 .*\/bindwright:update/);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("only the plain x.y.z form of a version reaches the text", async () => {
  const s = scene(`vvv0.1.0${"\n".repeat(50)}`);
  try {
    const text = await s.ask("2026-10-31", latest(null));
    assert.match(text, /come from 0\.1\.0 and the plugin/);
    assert.ok(!text.includes("v0.1.0") && !text.includes("\n\n"));
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a session starting meanwhile keeps the mark it saved", async () => {
  const s = scene("1.3.0");
  try {
    // Another session marks its repo while this one waits on the network.
    const slow = async () => {
      mkdirSync(dirname(s.cacheFile), { recursive: true });
      const theirs = { checked: "2026-10-31", latest: "1.4.0", shown: { other: "2026-10-31" } };
      writeFileSync(s.cacheFile, JSON.stringify(theirs));
      return "1.4.0";
    };
    assert.match(await s.ask("2026-10-31", slow), /\/bindwright:update/);
    const shown = JSON.parse(readFileSync(s.cacheFile, "utf8")).shown;
    assert.deepEqual(shown, { [s.repo]: "2026-10-31", other: "2026-10-31" });
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("drift names the extras the repo's setup expects, and nothing else", async () => {
  const s = scene("1.4.0");
  try {
    const ask = (driftFor, cwd = s.repo) =>
      notice({ cwd, today: "2026-10-31", cacheFile: s.cacheFile, pluginVersion: "1.4.0", fetchLatest: latest(null),
        driftFor });
    const text = await ask(async () => ["tasks", "x; rm -rf ~", "ci-watch"]);
    assert.equal(text, "This repo's Bindwright setup expects extras this machine lacks (tasks, ci-watch): "
      + "/bindwright:join walks through them, and remembers a no.");
    rmSync(s.cacheFile);
    assert.equal(await ask(async () => { throw new Error("no engine"); }), null);
    assert.equal(await ask(async () => ["tasks"], s.root), null, "outside a set-up repo");
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("a failed review counts send is named in a repo, and nowhere else", async () => {
  const s = scene("1.4.0");
  try {
    const ask = (countsFailedAt, cwd = s.repo) =>
      notice({ cwd, today: "2026-11-10", cacheFile: s.cacheFile, pluginVersion: "1.4.0", fetchLatest: latest(null),
        countsFailedAt });
    const failedAt = new Date(2026, 10, 9, 12).getTime();
    assert.match(await ask(failedAt), /this repo's last send failed \(2026-11-09\)/);
    rmSync(s.cacheFile);
    assert.equal(await ask(null), null, "no failure");
    assert.equal(await ask(failedAt, s.root), null, "outside a repo");
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

test("only a repo that still shares its counts reports a failed send", () => {
  const root = mkdtempSync(join(tmpdir(), "bw-counts-notice-"));
  try {
    const repo = join(root, "repo");
    const write = (state) => {
      mkdirSync(join(root, "bindwright"), { recursive: true });
      writeFileSync(join(root, "bindwright", "counts.json"), JSON.stringify(state));
    };
    const entry = (kind) => ({
      [repo]: { id: "0123456789abcdef0123456789abcdef", kind, since: "2026-11-01T00:00:00.000Z", failedAt: 5 },
    });
    const cases = [
      ["sharing, with a kind", { share: true, projects: entry("game") }, 5],
      ["left out of the counts", { share: true, projects: entry(null) }, null],
      ["sharing turned off", { share: false, projects: entry("game") }, null],
    ];
    for (const [name, state, failedAt] of cases) {
      write(state);
      assert.equal(countsFailedAtOf(repo, root), failedAt, name);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a helper at another version than the plugin points at /bindwright:update", async () => {
  const s = scene("1.4.0");
  try {
    const text = await notice({
      cwd: s.repo, today: "2026-11-08", cacheFile: s.cacheFile, pluginVersion: "1.4.0", helperVersion: "1.3.0",
      fetchLatest: latest(null),
    });
    assert.equal(text, "Bindwright's helper is 1.3.0 and the plugin is 1.4.0: "
      + "/bindwright:update brings the helper to the plugin's version.");
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});

const needs = { skip: !python && "needs Python 3.8+" };

test("the notice, run from the helper as /start-session runs it, tells the user and then stays quiet", needs, () => {
  const s = scene("0.1.0");
  try {
    // The helper where setup installs it, so a notice that followed the pin would find it.
    const home = join(s.root, "home");
    const helper = join(home, "node_modules", "bindwright");
    const pack = [join(repoRoot, "tools", "pack_plugin.py"), "--helper-out", helper];
    const packed = spawnSync(python, pack, { encoding: "utf8" });
    assert.equal(packed.status, 0, packed.stderr);
    // The plugin folder holds only its manifest here, at the helper's version.
    const plugin = join(s.root, "plugin");
    mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
    const version = readFileSync(join(helper, "VERSION"), "utf8").trim().replace(/^v/, "");
    writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "bindwright", version }));
    // The plugin pins a newer helper than the one installed: the notice must neither fetch nor install it.
    const ahead = "9.9.9";
    const file = `bindwright-${ahead}.tgz`;
    const url = `https://github.com/starfoxcom/bindwright/releases/download/v${ahead}/${file}`;
    const pin = { version: ahead, node: { file, url, sha256: "0".repeat(64) } };
    writeFileSync(join(plugin, "helper.json"), JSON.stringify(pin));
    // The helper reached through a linked home folder too.
    const linkedHome = join(s.root, "linked");
    symlinkSync(home, linkedHome, "junction");
    const linked = join(linkedHome, "node_modules", "bindwright");
    // A plugin checkout whose manifest names no version keeps it in a VERSION file.
    const checkout = join(s.root, "checkout");
    mkdirSync(join(checkout, ".claude-plugin"), { recursive: true });
    writeFileSync(join(checkout, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "bindwright" }));
    writeFileSync(join(checkout, "VERSION"), `v${version}\n`);
    const cases = [["helper", helper, plugin], ["linked", linked, plugin], ["checkout", helper, checkout]];
    for (const [name, root, pluginFolder] of cases) {
      const config = join(s.root, `config-${name}`);
      const env = {
        ...process.env, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_TMPDIR: join(s.root, "tmp"),
        BINDWRIGHT_LATEST_URL: "http://127.0.0.1:9/VERSION", // nothing listens there: offline
      };
      // A fresh scratch measurement, so the notice starts no background walk that could outlive the test.
      mkdirSync(join(config, "bindwright"), { recursive: true });
      const measured = { roots: [], total: 0, limit: 1, isOver: false, isPartial: false, sessions: [] };
      writeFileSync(join(config, "bindwright", "scratch-size.json"), JSON.stringify(measured));
      const setup = { schema: 1, extras: { tasks: "recommended" } };
      const project = { team: true, client: false, project: {}, advanced: { tracker: "github" }, setup };
      writeFileSync(join(s.repo, ".bindwright", "project.json"), JSON.stringify(project));
      const script = join(root, "hooks", "notice.mjs");
      const options = { cwd: s.repo, env, encoding: "utf8" };
      const run = () => spawnSync(process.execPath, [script, "--plugin", pluginFolder], options);
      const first = run();
      assert.equal(first.status, 0, first.stderr);
      assert.match(first.stdout, /from 0\.1\.0 .*\/bindwright:update/, name);
      assert.match(first.stdout, /expects extras this machine lacks \(tasks\)/);
      assert.doesNotMatch(first.stdout, /helper/, "a helper at the plugin's version says nothing");
      const second = run();
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "");
    }
    assert.equal(readFileSync(join(helper, "VERSION"), "utf8").trim(), version, "the helper is not moved");
    const installTraces = readdirSync(home).filter((f) => /^follow\.(lock|json)$|\.tgz$/.test(f));
    assert.deepEqual(installTraces, [], "the notice starts no install");
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
});
