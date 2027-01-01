// The clean-up after a runner's job (helper/hooks/runner-clean.sh), run for real on a made-up runner folder. It is
// for Linux and macOS runners, so Windows skips it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "helper", "hooks", "runner-clean.sh");
const unix = { skip: process.platform === "win32" && "a hook of Linux and macOS runners" };
const MB = 1024 * 1024;
const DAY_S = 24 * 3600;

// Runs `check` on a runner folder, whose name has a space, beside the home folder of its account.
function onRunner(check) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "runner-clean-")));
  const runner = join(root, "my runner");
  const work = join(runner, "_work");
  const put = (path, { days = 0, mb = 0 } = {}) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.alloc(mb * MB, 1));
    const time = Date.now() / 1000 - days * DAY_S;
    utimesSync(path, time, time);
    return path;
  };
  const tool = (name, days, mb) => {
    const file = put(join(work, "_tool", name, "x64", "bin"), { mb });
    const time = Date.now() / 1000 - days * DAY_S;
    utimesSync(join(work, "_tool", name), time, time);
    return file;
  };
  const clean = (env = {}) =>
    // The runner starts a hook with `bash -e`, where a command that fails ends the script and fails the job.
    spawnSync("bash", ["-e", script], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: join(root, "home"), RUNNER_WORKSPACE: join(work, "repo"), ...env },
    });
  try {
    mkdirSync(join(work, "repo"), { recursive: true });
    put(join(runner, ".runner"));
    check({ root, runner, work, sessions: join(root, "home", ".claude", "projects"), put, tool, clean });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a shared program mounted in the runner's folder does not count against its limit", unix, () => {
  onRunner(({ root, runner, put, tool, clean }) => {
    for (const part of ["bin", "externals"]) put(join(runner, part, "program"), { mb: 4 });
    const version = tool("node/22.0.0", 3, 1);
    // Answers as the real one does on a runner that runner-share.sh attached.
    const mountpoint = put(join(root, "path", "mountpoint"));
    const mounted = `"-q ${runner}/bin" | "-q ${runner}/externals"`;
    writeFileSync(mountpoint, `#!/bin/sh\ncase "$*" in ${mounted}) ;; *) exit 1 ;; esac\n`);
    chmodSync(mountpoint, 0o755);
    const shared = clean({ PATH: `${dirname(mountpoint)}:${process.env.PATH}`, RUNNER_DISK_MB: "5" });
    assert.deepEqual([shared.status, shared.stdout, existsSync(version)], [0, "", true]);

    const own = clean({ RUNNER_DISK_MB: "5" });
    assert.match(own.stdout, /holds 8 MB after the clean-up/);
    assert.ok(!existsSync(version));
  });
});

test("what no later job opens goes, and the rest stays", unix, () => {
  onRunner(({ runner, work, sessions, put, tool, clean }) => {
    const own = join(sessions, `${work.replace(/[^A-Za-z0-9]/g, "-")}-repo`);
    const gone = [
      put(join(work, "_actions", "me", "action.yml")),
      put(join(runner, "_diag", "old.log"), { days: 2 }),
      put(join(own, "old.jsonl"), { days: 2 }),
    ];
    const kept = [
      put(join(runner, "_diag", "new.log")),
      put(join(own, "new.jsonl")),
      put(join(own, "memory", "MEMORY.md"), { days: 90 }),
      put(join(sessions, "-home-me-project", "mine.jsonl"), { days: 90 }),
      put(join(work, "repo", "file"), { days: 90 }),
      tool("python/3.11", 90, 1),
    ];
    const run = clean();
    assert.deepEqual([run.status, run.stdout, run.stderr], [0, "", ""]);
    assert.deepEqual(gone.filter(existsSync), []);
    assert.deepEqual(kept.filter((path) => !existsSync(path)), []);
  });
});

test("over the limit the oldest tools go first, only until it fits", unix, () => {
  onRunner(({ tool, clean }) => {
    const [oldest, middle, newest] = [tool("python/3.11", 30, 4), tool("node/22", 20, 4), tool("node/24", 1, 4)];
    const run = clean({ RUNNER_DISK_MB: "10" });
    assert.deepEqual([run.status, run.stdout, run.stderr], [0, "", ""]);
    assert.deepEqual([oldest, middle, newest].map(existsSync), [false, true, true]);
  });
});

test("a runner that stays over its limit says so, and the job still passes", unix, () => {
  onRunner(({ work, put, clean }) => {
    const checkout = put(join(work, "repo", "big"), { mb: 6 });
    const run = clean({ RUNNER_DISK_MB: "5" });
    assert.equal(run.status, 0);
    assert.match(run.stdout, /holds \d+ MB after the clean-up, over its limit of 5 MB/);
    assert.ok(existsSync(checkout));
  });
});

test("a limit that is no whole number is said, and the default stands in", unix, () => {
  onRunner(({ tool, clean }) => {
    const kept = tool("node/24", 1, 4);
    for (const limit of ["3,000", "5GB", "2.5", "-1"]) {
      const run = clean({ RUNNER_DISK_MB: limit });
      assert.deepEqual([run.status, run.stderr], [0, ""]);
      assert.ok(run.stdout.startsWith(`RUNNER_DISK_MB in this runner's .env is '${limit}', not a whole number of MB`));
    }
    assert.ok(existsSync(kept));
  });
});

test("a tool folder linked in from elsewhere is left alone", unix, () => {
  onRunner(({ root, runner, work, put, clean }) => {
    const shared = put(join(root, "shared", "python", "3.11", "x64", "python"), { days: 90 });
    put(join(runner, "big"), { mb: 6 });
    mkdirSync(join(work, "_tool"));
    symlinkSync(join(root, "shared", "python"), join(work, "_tool", "python"));
    symlinkSync(join(root, "shared", "python"), join(work, "_tool", "node"));
    assert.equal(clean({ RUNNER_DISK_MB: "5" }).status, 0);
    assert.ok(existsSync(shared));
    rmSync(join(work, "_tool"), { recursive: true });
    symlinkSync(join(root, "shared"), join(work, "_tool"));
    assert.equal(clean({ RUNNER_DISK_MB: "5" }).status, 0);
    assert.ok(existsSync(shared));
  });
});

// root reads every folder, so this one takes another account.
const reader = { skip: unix.skip || (process.getuid() === 0 && "root can read every folder") };
test("a folder that cannot be read is said to be left out, not counted as nothing", reader, () => {
  onRunner(({ work, put, clean }) => {
    put(join(work, "repo", "locked", "big"), { mb: 6 });
    chmodSync(join(work, "repo", "locked"), 0);
    try {
      const run = clean({ RUNNER_DISK_MB: "5" });
      assert.equal(run.status, 0);
      assert.match(run.stdout, /holds more than the \d+ MB measured.*It may be over its limit of 5 MB/);
      put(join(work, "repo", "big"), { mb: 6 });
      assert.match(clean({ RUNNER_DISK_MB: "5" }).stdout, /holds at least \d+ MB after the clean-up, over its limit/);
    } finally {
      chmodSync(join(work, "repo", "locked"), 0o700);
    }
  });
});

test("a folder that is no runner's is left alone", unix, () => {
  onRunner(({ runner, work, put, clean }) => {
    rmSync(join(runner, ".runner"));
    const action = put(join(work, "_actions", "me", "action.yml"));
    for (const env of [{}, { RUNNER_WORKSPACE: "" }, { RUNNER_WORKSPACE: join(work, "missing") }]) {
      assert.equal(clean(env).status, 0);
    }
    assert.ok(existsSync(action));
  });
});
