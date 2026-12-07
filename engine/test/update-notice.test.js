// update-notice.py (the global hook) runs against a throwaway Claude config folder and a
// marketplace file on disk. A session start is checked by what it prints and by the files it
// leaves; `--refresh` is run directly, except where a local server counts the detached copy's ask.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { python } from "./python.js";
import { markHookShown } from "../../helper/hooks/notice.mjs";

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

// The marker whose creation claims a day's marketplace check.
function claimPath(layout, day) {
  return join(layout.config, "bindwright", `update-notice-checked-${day}`);
}

function claim(layout, day) {
  mkdirSync(join(layout.config, "bindwright"), { recursive: true });
  writeFileSync(claimPath(layout, day), "");
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A local marketplace that answers with `pins` and counts the requests it gets.
async function countingMarketplace(pins) {
  const body = JSON.stringify({ plugins: Object.entries(pins).map(([name, version]) => ({ name, version })) });
  const server = createServer((_, res) => {
    server.requests += 1;
    res.end(body);
  });
  server.requests = 0;
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  server.url = `http://127.0.0.1:${server.address().port}/marketplace.json`;
  return server;
}

async function withLayoutAsync(fn) {
  const layout = makeLayout();
  try {
    return await fn(layout);
  } finally {
    rmSync(layout.base, { recursive: true, force: true, maxRetries: 5 });
  }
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

// A session that began today: the day is already claimed, so a start asks nothing, and the
// pins are the ones a refresh of the published marketplace brings in.
function refreshedToday(layout) {
  claim(layout, localDay());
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

test("a refresh's pin is not shown by the start that claimed the day", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0" });
    claim(layout, localDay());
    assert.equal(start(layout), null, "a start before the refresh has no pin to show");
    refresh(layout);
    assert.equal(start(layout).systemMessage, bindLine("8.7.4", "8.8.0"), "the next start");
  });
});

test("the session start never waits on the marketplace and claims the day", { skip }, async () => {
  // Accepts connections and never answers, so a start that fetched would wait out the timeout.
  const server = createServer(() => {});
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  try {
    withLayout((layout) => {
      writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
      claim(layout, localDay(-1));
      const url = `http://127.0.0.1:${server.address().port}/marketplace.json`;
      const began = Date.now();
      const out = start(layout, { url });
      assert.ok(Date.now() - began < NOT_STARTED_MS, "the start waited on the marketplace");
      assert.equal(out, null, "nothing new is shown before a refresh");
      assert.ok(existsSync(claimPath(layout, localDay())), "today is claimed");
      assert.ok(!existsSync(claimPath(layout, localDay(-1))), "yesterday's marker is removed");
    });
  } finally {
    server.close();
  }
});

test("the marketplace is asked once a day, by the start that claims it", { skip }, async () => {
  const server = await countingMarketplace({ bindwright: "8.8.0" });
  try {
    await withLayoutAsync(async (layout) => {
      writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
      assert.equal(start(layout, { url: server.url }), null, "the claiming start");
      for (let waited = 0; server.requests === 0 && waited < 5000; waited += 50) await pause(50);
      assert.equal(server.requests, 1, "the detached copy asked the marketplace");
      for (let waited = 0; !existsSync(cachePath(layout)) && waited < 5000; waited += 50) await pause(50);
      assert.equal(start(layout, { url: server.url }).systemMessage, bindLine("8.7.4", "8.8.0"));
      await pause(1000);
      assert.equal(server.requests, 1, "a later start the same day asks nothing");
    });
  } finally {
    server.close();
  }
});

// A folder its owner cannot write is still writable for root, and on Windows a folder's
// read-only flag does not stop new files.
const canLockFolder = process.platform !== "win32" && process.getuid?.() !== 0;

test("a config folder that cannot be written shows nothing and asks nothing", {
  skip: skip || (!canLockFolder && "needs a folder its owner cannot write"),
}, async () => {
  const server = await countingMarketplace({ bindwright: "8.8.0" });
  try {
    await withLayoutAsync(async (layout) => {
      writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
      writeCache(layout, { pins: { bindwright: "8.8.0" }, shown: {} });
      chmodSync(join(layout.config, "bindwright"), 0o500);
      try {
        assert.equal(start(layout, { url: server.url }), null, "a notice it cannot mark would repeat");
        assert.equal(start(layout, { url: server.url }), null, "the second start");
        await pause(1000);
        assert.equal(server.requests, 0, "no start claimed the day");
      } finally {
        chmodSync(join(layout.config, "bindwright"), 0o700);
      }
    });
  } finally {
    server.close();
  }
});

test("a release /start-session announced today is not announced again by the hook", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    publish(layout, { bindwright: "8.8.0", findwright: "2.7.0" });
    writeCache(layout, { pins: {}, shown: { "findwright@2.6.0": localDay() } });
    markHookShown(layout.config, "8.8.0");
    assert.deepEqual(readCache(layout).shown, { "findwright@2.6.0": localDay() },
      "nothing is marked before the hook claims the day");
    refreshedToday(layout);
    markHookShown(layout.config, "8.8.0");
    assert.equal(readCache(layout).shown["findwright@2.6.0"], localDay(), "the hook's own marks stay");
    assert.equal(start(layout), null);
  });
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
    ["a parent folder's project entry is ignored, as Claude Code reads only the session folder", (l) => [
      user("8.8.0"), project(join(l.base, "work"), "8.6.0"),
    ], null],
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

test("a plugin turned off in the most specific settings file that names it gets no notice", { skip }, () => {
  const writeSettings = (folder, name, enabled) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), JSON.stringify({ enabledPlugins: { "bindwright@wrights": enabled } }));
  };
  const rows = [
    ["off for the user", (l) => writeSettings(l.config, "settings.json", false), false],
    ["off in the project", (l) => writeSettings(join(l.cwd, ".claude"), "settings.json", false), false],
    ["on locally over off for the user", (l) => {
      writeSettings(l.config, "settings.json", false);
      writeSettings(join(l.cwd, ".claude"), "settings.local.json", true);
    }, true],
    ["off locally over on in the project", (l) => {
      writeSettings(join(l.cwd, ".claude"), "settings.json", true);
      writeSettings(join(l.cwd, ".claude"), "settings.local.json", false);
    }, false],
    ["off in a parent folder, which Claude Code does not read", (l) => {
      writeSettings(join(dirname(l.cwd), ".claude"), "settings.json", false);
    }, true],
  ];
  for (const [name, setup, shows] of rows) {
    withLayout((layout) => {
      writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
      publish(layout, { bindwright: "8.8.0" });
      setup(layout);
      refreshedToday(layout);
      const out = start(layout);
      if (shows) assert.equal(out.systemMessage, bindLine("8.7.4", "8.8.0"), name);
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

test("a refresh writes the marketplace's pins and keeps the shown marks as they are", { skip }, () => {
  withLayout((layout) => {
    publish(layout, { bindwright: "8.8.0", findwright: "2.7.0" });
    writeCache(layout, { pins: {}, shown: { "bindwright@8.7.0": localDay(-1) } });
    refresh(layout);
    assert.deepEqual(readCache(layout), {
      pins: { bindwright: "8.8.0", findwright: "2.7.0" },
      shown: { "bindwright@8.7.0": localDay(-1) },
    });
  });
});

test("a refresh against a missing marketplace keeps the old pins", { skip }, () => {
  withLayout((layout) => {
    writePlugins(layout, { "bindwright@wrights": [user("8.7.4")] });
    claim(layout, localDay());
    writeCache(layout, { pins: { bindwright: "8.8.0" }, shown: {} });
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
