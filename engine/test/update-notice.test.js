// update-notice.py (the global hook) runs against a throwaway Claude config folder and a
// marketplace file on disk. What it prints at session start is what is checked; the cache it
// keeps is seen only through what a later start prints.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

function writeCache(layout, cache) {
  mkdirSync(join(layout.config, "bindwright"), { recursive: true });
  writeFileSync(join(layout.config, "bindwright", "update-notice.json"), JSON.stringify(cache));
}

// Runs the hook as a session start in `layout.cwd`, with the marketplace at `url`. Returns the
// parsed answer, or null when the hook printed nothing.
function start(layout, { cwd = layout.cwd, url = pathToFileURL(layout.marketplace).href } = {}) {
  const r = spawnSync(python, ["-I", hook], {
    input: JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id: SESSION, cwd }),
    encoding: "utf8",
    env: {
      ...process.env, CLAUDE_CONFIG_DIR: layout.config, BINDWRIGHT_MARKETPLACE_URL: url,
      HOME: layout.home, USERPROFILE: layout.home,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

test("a newer pin for an installed user-scope plugin prints one line naming both versions", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
    const out = start(layout);
    assert.deepEqual(out.systemMessage.split("\n"), [bindLine("8.7.4", "8.8.0")]);
    assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
    assert.equal(out.hookSpecificOutput.additionalContext,
      `[update-notice] ${bindLine("8.7.4", "8.8.0")} Mention this to the user once in your first reply.`);
  });
});

test("a second start the same day prints nothing", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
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
      assert.equal(start(layout), null, name);
    });
  }
});

test("a leading v on a pin is left out of the text", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "v8.8.0" });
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
    assert.equal(start(layout), null);
  });
});

test("both Bindwright and FindWright behind give two lines", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")], "findwright@wrights": [user("2.6.0")] });
    publish(layout, { bindwright: "8.8.0", findwright: "2.7.0" });
    assert.deepEqual(start(layout).systemMessage.split("\n"), [bindLine("8.7.4", "8.8.0"), findLine("2.6.0", "2.7.0")]);
  });
});

test("a plugin with no display name is named as the marketplace names it", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "my-tool@wrights": [user("0.9.0")] });
    publish(layout, { "my-tool": "1.0.0" });
    assert.equal(start(layout).systemMessage,
      `my-tool 1.0.0 is out; this computer has 0.9.0. ${HINT}`);
  });
});

test("an unreachable marketplace on a later day keeps the cached pins", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    writeCache(layout, { checked: localDay(-1), pins: { bindwright: "8.8.0" }, shown: {} });
    const missing = pathToFileURL(join(layout.base, "missing.json")).href;
    assert.equal(start(layout, { url: missing }).systemMessage, bindLine("8.7.4", "8.8.0"));
  });
});

test("a cache that cannot be written still lets the notice print", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
    // A file where the cache folder should be makes the write fail.
    writeFileSync(join(layout.config, "bindwright"), "not a folder");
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
      assert.equal(start(layout), null, name);
    });
  }
});
