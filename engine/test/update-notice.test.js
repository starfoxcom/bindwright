// update-notice.py (the global hook) runs against a throwaway Claude config folder and a
// marketplace file on disk. A session start is checked by what it prints and by the cache it
// leaves; `--refresh` is run directly, since a session start's detached copy is not waited on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { python } from "./python.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hook = join(repo, "_core", "global-template", "hooks", "update-notice.py");
const skip = !python && "needs Python 3.8+";
const SESSION = "this-session";
const HINT = "/plugin updates it, or /bindwright:update in a repo Bindwright set up, then /reload-plugins.";
const NOT_STARTED_MS = 1500;

const bindLine = (installed, pinned) => `Bindwright ${pinned} is out; this computer has ${installed}. ${HINT}`;
const findLine = (installed, pinned) => `FindWright ${pinned} is out; this computer has ${installed}. ${HINT}`;

// The day `offsetDays` from today, as the hook reads the local date.
function localDay(offsetDays = 0) {
  const day = new Date();
  day.setDate(day.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

function makeLayout() {
  const base = mkdtempSync(join(tmpdir(), "bw-update-notice-"));
  const layout = {
    base,
    config: join(base, "claude"),
    home: join(base, "home"),
    cwd: join(base, "work", "app"),
    marketplace: join(base, "marketplace.json"),
  };
  mkdirSync(join(layout.config, "plugins"), { recursive: true });
  mkdirSync(layout.home);
  return layout;
}

function withLayout(fn) {
  const layout = makeLayout();
  try {
    return fn(layout);
  } finally {
    rmSync(layout.base, { recursive: true, force: true, maxRetries: 5 });
  }
}

const user = (version) => ({ scope: "user", version, installPath: "unused" });
const project = (projectPath, version) => ({ scope: "project", projectPath, version, installPath: "unused" });
const fileUrl = (path) => pathToFileURL(path).href;

function writeInstalled(layout, text) {
  writeFileSync(join(layout.config, "plugins", "installed_plugins.json"), text);
}

function writePlugins(layout, plugins) {
  writeInstalled(layout, JSON.stringify({ version: 2, plugins }));
}

function publishRaw(layout, text) {
  writeFileSync(layout.marketplace, text);
}

// `pins` maps each plugin name to the version the marketplace pins.
function publish(layout, pins) {
  publishRaw(layout, JSON.stringify({ plugins: Object.entries(pins).map(([name, version]) => ({ name, version })) }));
}

function cachePath(layout) {
  return join(layout.config, "bindwright", "update-notice.json");
}

function writeCache(layout, cache) {
  mkdirSync(join(layout.config, "bindwright"), { recursive: true });
  writeFileSync(cachePath(layout), JSON.stringify(cache));
}

function readCache(layout) {
  return JSON.parse(readFileSync(cachePath(layout), "utf8"));
}

function env(layout, url) {
  return {
    ...process.env, CLAUDE_CONFIG_DIR: layout.config, BINDWRIGHT_MARKETPLACE_URL: url,
    HOME: layout.home, USERPROFILE: layout.home,
  };
}

// Runs the hook as a session start in `layout.cwd`. Returns the parsed answer, or null when the
// hook printed nothing. The start never waits on the detached copy it may leave running.
function start(layout, { cwd = layout.cwd, url = fileUrl(layout.marketplace) } = {}) {
  const r = spawnSync(python, ["-I", hook], {
    input: JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id: SESSION, cwd }),
    encoding: "utf8",
    env: env(layout, url),
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

// Asks the marketplace the way the detached copy does, and keeps its output empty.
function refresh(layout, url = fileUrl(layout.marketplace)) {
  const r = spawnSync(python, ["-I", hook, "--refresh"], { encoding: "utf8", env: env(layout, url) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
}

// A session that began today: the check is already stamped, so a start asks nothing, and the
// pins are the ones a refresh of the published marketplace brings in.
function refreshedToday(layout) {
  writeCache(layout, { checked: localDay(), pins: {}, shown: {} });
  refresh(layout);
}

test("a newer pin shows from the next start as one line naming both versions", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
    refreshedToday(layout);
    const out = start(layout);
    assert.deepEqual(out.systemMessage.split("\n"), [bindLine("8.7.4", "8.8.0")]);
    assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
    assert.equal(out.hookSpecificOutput.additionalContext,
      `[update-notice] ${bindLine("8.7.4", "8.8.0")} Mention this to the user once in your first reply.`);
  });
});

test("a refresh's pin is not shown by the start that stamped the day", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
    writeCache(layout, { checked: localDay(), pins: {}, shown: {} });
    assert.equal(start(layout), null, "a start before the refresh has no pin to show");
    refresh(layout);
    assert.equal(start(layout).systemMessage, bindLine("8.7.4", "8.8.0"), "the next start");
  });
});

test("the session start never waits on the marketplace and stamps the day", { skip }, async () => {
  // Accepts connections and never answers, so a start that fetched would wait out the timeout.
  const server = createServer(() => {});
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  try {
    withLayout((layout) => {
      writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
      writeCache(layout, { checked: localDay(-1), pins: {}, shown: {} });
      const url = `http://127.0.0.1:${server.address().port}/marketplace.json`;
      const began = Date.now();
      const out = start(layout, { url });
      assert.ok(Date.now() - began < NOT_STARTED_MS, "the start waited on the marketplace");
      assert.equal(out, null, "nothing new is shown before a refresh");
      assert.equal(readCache(layout).checked, localDay());
    });
  } finally {
    server.close();
  }
});

test("a second start the same day prints nothing", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
    refreshedToday(layout);
    assert.notEqual(start(layout), null, "the day's first start");
    assert.equal(start(layout), null, "a second start the same day");
  });
});

test("a pin equal to or older than the install prints nothing", { skip }, () => {
  const rows = [
    ["the same version", "8.7.4", "8.7.4"],
    ["an older patch", "8.7.4", "8.7.3"],
    ["an older minor", "8.7.4", "8.6.9"],
  ];
  for (const [name, installed, pinned] of rows) {
    withLayout((layout) => {
      writePlugins(layout, { "bindwright@wrights": [user(installed)] });
      publish(layout, { bindwright: pinned });
      refreshedToday(layout);
      assert.equal(start(layout), null, name);
    });
  }
});

test("a leading v on a pin is left out of the text", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "v8.8.0" });
    refreshedToday(layout);
    assert.equal(start(layout).systemMessage, bindLine("8.7.4", "8.8.0"));
  });
});

test("the project entry for the session folder decides, and another folder's entry is ignored", { skip }, () => {
  const rows = [
    ["the session folder's own project entry", (l) => [user("8.8.0"), project(l.cwd, "8.6.0")], "8.6.0"],
    ["a parent folder's project entry", (l) => [user("8.8.0"), project(join(l.base, "work"), "8.6.0")], "8.6.0"],
    ["another folder's project entry is ignored", (l) => [
      user("8.8.0"), project(join(l.base, "work", "other"), "8.0.0"),
    ], null],
  ];
  for (const [name, entries, expected] of rows) {
    withLayout((layout) => {
      writePlugins(layout, { "bindwright@wrights": entries(layout) });
      publish(layout, { bindwright: "8.8.0" });
      refreshedToday(layout);
      const out = start(layout);
      if (expected) assert.equal(out.systemMessage, bindLine(expected, "8.8.0"), name);
      else assert.equal(out, null, name);
    });
  }
});

test("a plugin installed from another marketplace is ignored", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@other": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
    refreshedToday(layout);
    assert.equal(start(layout), null);
  });
});

test("both Bindwright and FindWright behind give two lines", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")], "findwright@wrights": [user("2.6.0")] });
    publish(layout, { bindwright: "8.8.0", findwright: "2.7.0" });
    refreshedToday(layout);
    assert.deepEqual(start(layout).systemMessage.split("\n"), [bindLine("8.7.4", "8.8.0"), findLine("2.6.0", "2.7.0")]);
  });
});

test("a plugin with no display name is named as the marketplace names it", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "my-tool@wrights": [user("0.9.0")] });
    publish(layout, { "my-tool": "1.0.0" });
    refreshedToday(layout);
    assert.equal(start(layout).systemMessage,
      `my-tool 1.0.0 is out; this computer has 0.9.0. ${HINT}`);
  });
});

test("a refresh writes the marketplace's pins and keeps checked and shown as they are", { skip }, () => {
  withLayout((layout) => {
    publish(layout, { bindwright: "8.8.0", findwright: "2.7.0" });
    writeCache(layout, { checked: localDay(-1), pins: {}, shown: { "bindwright@8.7.0": localDay(-1) } });
    refresh(layout);
    assert.deepEqual(readCache(layout), {
      checked: localDay(-1), pins: { bindwright: "8.8.0", findwright: "2.7.0" },
      shown: { "bindwright@8.7.0": localDay(-1) },
    });
  });
});

test("a refresh against a missing marketplace keeps the old pins", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    writeCache(layout, { checked: localDay(), pins: { bindwright: "8.8.0" }, shown: {} });
    refresh(layout, fileUrl(join(layout.base, "missing.json")));
    assert.equal(start(layout).systemMessage, bindLine("8.7.4", "8.8.0"));
  });
});

test("a malformed file or version prints nothing and exits 0", { skip }, () => {
  const rows = [
    ["installed_plugins.json is not JSON", (l) => {
      writeInstalled(l, "{");
      publish(l, { bindwright: "8.8.0" });
    }],
    ["installed_plugins.json has plugins that are not an object", (l) => {
      writeInstalled(l, JSON.stringify({ version: 2, plugins: [] }));
      publish(l, { bindwright: "8.8.0" });
    }],
    ["the marketplace file is not JSON", (l) => {
      writePlugins(l, { "bindwright@wrights": [user("8.7.4")] });
      publishRaw(l, "not json");
    }],
    ["the marketplace's plugins are not a list", (l) => {
      writePlugins(l, { "bindwright@wrights": [user("8.7.4")] });
      publishRaw(l, JSON.stringify({ plugins: { bindwright: "8.8.0" } }));
    }],
    ["a pin is not x.y.z", (l) => {
      writePlugins(l, { "bindwright@wrights": [user("8.7.4")] });
      publish(l, { bindwright: "8.8" });
    }],
    ["an installed version is not x.y.z", (l) => {
      writePlugins(l, { "bindwright@wrights": [user("latest")] });
      publish(l, { bindwright: "8.8.0" });
    }],
  ];
  for (const [name, setup] of rows) {
    withLayout((layout) => {
      setup(layout);
      refreshedToday(layout);
      assert.equal(start(layout), null, name);
    });
  }
});

test("a plugin name or version with quotes, spaces or a newline never reaches the text", { skip }, () => {
  const rows = [
    ["a plugin name with quotes and a newline", (l) => {
      writePlugins(l, { 'evil "x"\n@wrights': [user("8.7.4")] });
      publish(l, { 'evil "x"\n': "8.8.0" });
    }],
    ["a version with spaces, quotes and a newline", (l) => {
      writePlugins(l, { "bindwright@wrights": [user("8.7.4")] });
      publish(l, { bindwright: '8.8.0"; rm -rf \n' });
    }],
  ];
  for (const [name, setup] of rows) {
    withLayout((layout) => {
      setup(layout);
      refreshedToday(layout);
      assert.equal(start(layout), null, name);
    });
  }
});
