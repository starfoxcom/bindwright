// The runner program every Linux runner shares (helper/hooks/runner-share.sh), run for real on a made-up computer:
// its own root folder, a fake systemctl that answers for the runners a test sets up, and a fake GitHub with one
// release. It needs systemd's own paths and GNU tools, so only Linux runs it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "helper", "hooks", "runner-share.sh");
const linux = { skip: process.platform !== "linux" && "systemd's runners are on Linux" };
const unitOf = (name) => `actions.runner.me-game.${name}.service`;

// Every property is a file, systemd/<unit>/<property>. Each try-restart of a runner, and turning on the timer, is a
// line in systemd/calls; a plain start or stop is a command it does not know, which fails and leaves no line. It
// answers as systemd 255 does: a property without a value is an empty line and no failure, and a unit that does not
// run is exit code 3. A question that never reaches systemd, here one with a file <property>.unasked, prints nothing
// and fails.
const SYSTEMCTL = `#!/bin/bash
cd "$FAKE/systemd" 2>/dev/null || exit 1
exec 2>/dev/null
case "$1" in
  list-unit-files) for u in actions.runner.*; do echo "$u enabled enabled"; done ;;
  show) [ "$2 $4" = "-p --value" ] && [ ! -e "$5/$3.unasked" ] && { cat "$5/$3" || echo; } ;;
  is-active) [ "$2" != --quiet ] || { shift; exec > /dev/null; }
    [ ! -e "$2/ActiveState.unasked" ] || exit 1
    cat "$2/ActiveState"
    grep -qx active "$2/ActiveState" || exit 3 ;;
  try-restart) [ -d "$2" ] && echo "restart $2" >> calls ;;
  daemon-reload) [ ! -e fails ] ;;
  enable) [ "$*" = "enable --now --quiet ci-runner-update.timer" ] && echo timer >> calls ;;
  *) exit 1 ;;
esac`;
const CURL = `#!/bin/bash
case "$*" in
  *api.github.com/repos/actions/runner/releases/latest) cat "$FAKE/release.json" ;;
  *"/releases/download/v9.1.0/"*) while [ "$1" != -o ]; do shift; done; cp "$FAKE/program.tar.gz" "$2" ;;
  *) exit 22 ;;
esac`;
const RUNUSER = `#!/bin/bash
[ "$1 $2 $3 $PWD" = "-u gh-runner -- /" ] && shift 3 && exec "$@"`;

function onComputer(check) {
  const fake = realpathSync(mkdtempSync(join(tmpdir(), "runner-share-")));
  const root = join(fake, "root");
  const store = join(root, "opt", "ci-runner");
  const units = join(root, "etc", "systemd", "system");
  const put = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const shell = (...argv) => assert.equal(spawnSync(argv[0], argv.slice(1)).status, 0);
  // A runner in a folder of its own. With a pid it runs, on the copy `version`, with these processes.
  const runner = (name, { pid = 0, version = "", processes = ["Runner.Listener"] } = {}) => {
    const folder = join(fake, name);
    put(join(folder, "bin", "Runner.Listener"), "own");
    put(join(folder, "externals", "node"), "own");
    put(join(folder, "runsvc.sh"), "own");
    const state = { MainPID: pid, ActiveState: pid ? "active" : "inactive", ControlGroup: pid ? `/${name}` : "" };
    const facts = { WorkingDirectory: folder, User: "gh-runner", ...state };
    for (const [key, value] of Object.entries(facts)) put(join(fake, "systemd", unitOf(name), key), `${value}\n`);
    if (!pid) return folder;
    put(join(root, "proc", `${pid}`, "mountinfo"), `1 2 8:1 /opt/ci-runner/${version}/bin ${folder}/bin ro - ext4\n`);
    const pids = processes.map((_, i) => `${pid}${i}`);
    processes.forEach((comm, i) => put(join(root, "proc", pids[i], "comm"), `${comm}\n`));
    put(join(root, "sys", "fs", "cgroup", name, "cgroup.procs"), `${pids.join("\n")}\n`);
    return folder;
  };
  const release = (sum) => {
    const asset = (name, digest) => ({ name, label: "", digest: `sha256:${digest}` });
    const own = ["x64", "arm64"].map((arch) => asset(`actions-runner-linux-${arch}-9.1.0.tar.gz`, sum));
    const assets = [asset("actions-runner-win-x64-9.1.0.zip", "0".repeat(64)), ...own];
    put(join(fake, "release.json"), JSON.stringify({ tag_name: "v9.1.0", name: "v9.1.0", assets }, null, 2));
  };
  const env = { PATH: `${join(fake, "path")}:${process.env.PATH}`, FAKE: fake, RUNNER_SHARE_ROOT: root };
  // As root with its files closed to every other account.
  const share = (...argv) => spawnSync("bash", share.command(...argv), share.options);
  share.command = (...argv) => ["-c", 'umask 077; exec bash "$0" "$@"', script, ...argv];
  share.options = { encoding: "utf8", env };
  const calls = () => {
    const log = join(fake, "systemd", "calls");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  try {
    for (const [name, text] of Object.entries({ systemctl: SYSTEMCTL, curl: CURL, runuser: RUNUSER })) {
      chmodSync(put(join(fake, "path", name), text), 0o755);
    }
    mkdirSync(units, { recursive: true });
    put(join(root, "sys", "fs", "cgroup", "cgroup.controllers"), "cpu memory pids\n");
    put(join(root, "proc", "1", "mountinfo"), "1 0 8:1 / / rw - ext4\n");
    put(join(fake, "program", "bin", "Runner.Listener"), "9.1.0");
    put(join(fake, "program", "bin", "runsvc.sh"), "9.1.0");
    put(join(fake, "program", "externals", "node"), "9.1.0");
    put(join(fake, "program", "config.sh"), "");
    shell("tar", "-czf", join(fake, "program.tar.gz"), "-C", join(fake, "program"), ".");
    release(createHash("sha256").update(readFileSync(join(fake, "program.tar.gz"))).digest("hex"));
    check({ fake, store, units, put, runner, release, share, calls });
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
}

const isOk = (run) => assert.deepEqual([run.status, run.stderr], [0, ""]);
const text = (...path) => readFileSync(join(...path), "utf8");

test("an update takes the newest release, and an archive with another checksum changes nothing", linux, () => {
  onComputer(({ store, put, release, share }) => {
    put(join(store, ".new.cutoff", "program", "bin", "Runner.Listener"), "half of it");
    isOk(share("update"));
    assert.deepEqual(readdirSync(store).sort(), [".lock", "9.1.0", "current"]);
    assert.equal(readlinkSync(join(store, "current")), "9.1.0");
    assert.equal(text(store, "current", "bin", "Runner.Listener"), "9.1.0");
    assert.deepEqual(readdirSync(join(store, "9.1.0")).sort(), ["bin", "externals"]);
    for (const folder of [store, join(store, "9.1.0", "bin")]) assert.equal(statSync(folder).mode & 0o777, 0o755);
    isOk(share("update"));
  });
  onComputer(({ store, put, release, share }) => {
    put(join(store, "9.0.0", "bin", "Runner.Listener"), "9.0.0");
    for (const sum of ["0".repeat(64), "not a checksum"]) {
      release(sum);
      assert.equal(share("update").status, 1);
      assert.deepEqual(readdirSync(store).filter((name) => name !== ".lock"), ["9.0.0"]);
    }
  });
});

test("an old copy that could not be deleted in full is not taken for a whole one later", linux, () => {
  onComputer(({ store, put, share }) => {
    const program = dirname(put(join(store, "8.0.0", "bin", "Runner.Listener"), "8.0.0"));
    chmodSync(program, 0o555);
    share("update");
    assert.ok(!existsSync(join(store, "8.0.0")));
    const rest = join(store, ".new.8.0.0", "bin");
    if (existsSync(rest)) chmodSync(rest, 0o755);
    isOk(share("update"));
    assert.deepEqual(readdirSync(store).sort(), [".lock", "9.1.0", "current"]);
  });
});

test("an update starts an idle runner again, leaves a busy one, and keeps the copy that one uses", linux, () => {
  onComputer(({ store, units, put, runner, share, calls }) => {
    for (const version of ["8.0.0", "9.0.0"]) put(join(store, version, "bin", "Runner.Listener"), version);
    const jobs = { idle: ["Runner.Listener"], busy: ["Runner.Listener", "Runner.Worker"] };
    runner("idle", { pid: 10, version: "9.0.0", processes: jobs.idle });
    runner("busy", { pid: 20, version: "9.0.0", processes: jobs.busy });
    runner("current", { pid: 30, version: "9.1.0", processes: jobs.idle });
    runner("off", {});
    runner("own", { pid: 50, processes: jobs.idle });
    for (const name of ["idle", "busy", "current", "off"]) {
      put(join(units, `${unitOf(name)}.d`, "shared-program.conf"), "");
    }
    isOk(share("update"));
    assert.deepEqual(calls(), [`restart ${unitOf("idle")}`]);
    assert.deepEqual(readdirSync(store).filter((name) => /^\d/.test(name)).sort(), ["9.0.0", "9.1.0"]);
  });
});

test("a runner systemd gives no answer about is left alone, and so is the copy it uses", linux, () => {
  onComputer(({ fake, store, units, put, runner, share, calls }) => {
    put(join(store, "9.0.0", "bin", "Runner.Listener"), "9.0.0");
    const groups = join(fake, "root", "sys", "fs", "cgroup");
    const answer = (name, property, value) => put(join(fake, "systemd", unitOf(name), property), `${value}\n`);
    const answers = {
      "process-unasked": (name) => answer(name, "MainPID.unasked", ""),
      "process-empty": (name) => answer(name, "MainPID", ""),
      "process-ended": (name) => answer(name, "MainPID", "0"),
      "mounts-empty": (name, pid) => put(join(fake, "root", "proc", `${pid}`, "mountinfo"), ""),
      "group-unasked": (name) => answer(name, "ControlGroup.unasked", ""),
      "group-empty": (name) => answer(name, "ControlGroup", ""),
      "list-missing": (name) => rmSync(join(groups, name, "cgroup.procs")),
      "list-empty": (name) => put(join(groups, name, "cgroup.procs"), ""),
    };
    // Without a runner's group, the list read would be the root group's, which holds none of its processes.
    put(join(groups, "cgroup.procs"), "1\n");
    Object.entries(answers).forEach(([name, change], i) => {
      const pid = 10 * (i + 1);
      // The first four are idle, or the job they have would keep them from a restart too.
      const job = i < 4 ? [] : ["Runner.Worker"];
      runner(name, { pid, version: "9.0.0", processes: ["Runner.Listener", ...job] });
      change(name, pid);
      put(join(units, `${unitOf(name)}.d`, "shared-program.conf"), "");
    });
    isOk(share("update"));
    assert.deepEqual(calls(), []);
    assert.ok(existsSync(join(store, "9.0.0")));

    rmSync(join(fake, "root", "proc"), { recursive: true });
    assert.match(share("update").stderr, /could not read what is mounted/);
    assert.ok(existsSync(join(store, "9.0.0")));
  });
});

test("attached runners use the copy and share one limit, and detached ones have their own again", linux, () => {
  onComputer(({ store, units, runner, share, calls }) => {
    const [one, two] = [runner("one"), runner("two")];
    isOk(share("update"));
    isOk(share("attach", "me/my-game", "6000", one, two));
    assert.equal(text(units, "runners-me-my:game.slice"), "[Slice]\nMemoryMax=6000M\nMemorySwapMax=0\n");
    assert.match(text(units, "ci-runner-update.service"), /^ExecStart=\/bin\/bash ".*\/runner-share\.sh" update$/m);
    for (const [name, folder] of [["one", one], ["two", two]]) {
      const dropIn = text(units, `${unitOf(name)}.d`, "shared-program.conf");
      assert.match(dropIn, /^Slice=runners-me-my:game\.slice$/m);
      assert.match(dropIn, /^ExecStart=\nExecStart=\/bin\/bash .*\/opt\/ci-runner\/current\/bin\/runsvc\.sh$/m);
      assert.match(dropIn, new RegExp(`^BindReadOnlyPaths=.*/opt/ci-runner/current/bin:${folder}/bin$`, "m"));
      assert.deepEqual(readdirSync(join(folder, "bin")), []);
    }
    assert.deepEqual(calls(), ["timer"]);

    const held = 'exec 8> "$1"; flock 8; shift; exec bash "$@" 8>&8';
    const argv = ["-c", held, "-", join(store, ".lock"), ...share.command("detach", one)];
    const during = spawnSync("bash", argv, share.options);
    assert.match(during.stderr, /an update or a detach runs/);
    assert.deepEqual(readdirSync(join(one, "bin")), []);
    isOk(share("detach", one));
    assert.equal(text(one, "bin", "Runner.Listener"), "9.1.0");
    assert.equal(text(one, "externals", "node"), "9.1.0");
    assert.equal(text(one, "runsvc.sh"), "9.1.0", "the start script may name a folder only its own release has");
    assert.equal(statSync(join(one, "runsvc.sh")).mode & 0o777, 0o755);
    assert.ok(!existsSync(join(units, `${unitOf("one")}.d`, "shared-program.conf")));
  });
});

test("a runner that updated itself gives up its linked program, and no link is written through", linux, () => {
  onComputer(({ put, runner, share }) => {
    const folder = runner("one");
    const outside = dirname(put(join(folder, "..", "outside", "file"), "not the runner's"));
    isOk(share("update"));
    const link = () => {
      for (const part of ["bin", "externals"]) {
        renameSync(join(folder, part), join(folder, `${part}.8.0.0`));
        symlinkSync(join(folder, `${part}.8.0.0`), join(folder, part));
      }
    };
    link();
    isOk(share("attach", "me/game", "6000", folder));
    assert.deepEqual(readdirSync(folder).sort(), ["bin", "externals", "runsvc.sh"]);
    assert.ok(["bin", "externals"].every((part) => lstatSync(join(folder, part)).isDirectory()));

    rmSync(join(folder, "bin"), { recursive: true });
    symlinkSync(outside, join(folder, "bin"));
    rmSync(join(folder, "runsvc.sh"));
    symlinkSync(join(outside, "file"), join(folder, "runsvc.sh"));
    isOk(share("detach", folder));
    assert.equal(text(folder, "bin", "Runner.Listener"), "9.1.0");
    assert.equal(text(folder, "runsvc.sh"), "9.1.0");
    assert.deepEqual(readdirSync(outside), ["file"]);
    assert.equal(text(outside, "file"), "not the runner's");
  });
});

test("repos of two owners, or with names that look alike, each get a limit of their own", linux, () => {
  onComputer(({ units, runner, share }) => {
    isOk(share("update"));
    const repos = ["me/app", "org/app", "me-org/app", "me_org/app", "me/org-app", "me/org_app", "me/org.app"];
    repos.forEach((repo, i) => isOk(share("attach", repo, `${1200 * (i + 1)}`, runner(`r${i}`))));
    const limits = readdirSync(units).filter((name) => name.endsWith(".slice")).map((name) => text(units, name));
    assert.equal(new Set(limits).size, repos.length);
  });
});

test("a runner keeps its program until systemd has the shared one for it", linux, () => {
  onComputer(({ fake, put, runner, share }) => {
    const folder = runner("one");
    isOk(share("update"));
    const reload = put(join(fake, "systemd", "fails"), "");
    assert.equal(share("attach", "me/game", "6000", folder).status, 1);
    assert.equal(text(folder, "bin", "Runner.Listener"), "own");
    rmSync(reload);
    isOk(share("attach", "me/game", "6000", folder));
    assert.deepEqual(readdirSync(join(folder, "bin")), []);

    const controllers = join(fake, "root", "sys", "fs", "cgroup", "cgroup.controllers");
    put(controllers, "cpu pids\n");
    assert.match(share("attach", "me/game", "6000", folder).stderr, /needs cgroup v2 with its memory controller/);
    rmSync(controllers);
    assert.match(share("attach", "me/game", "6000", folder).stderr, /needs cgroup v2 with its memory controller/);
  });
});

test("nothing changes for a runner that runs, a folder with no service, or a bad limit", linux, () => {
  onComputer(({ fake, units, put, runner, share }) => {
    const [off, on, silent] = [runner("off"), runner("on", { pid: 10 }), runner("silent", { pid: 20 })];
    put(join(fake, "systemd", unitOf("silent"), "ActiveState.unasked"), "");
    const stranger = dirname(put(join(off, "..", "stranger", "bin", "file"), "own"));
    const attach = (limit, ...folders) => share("attach", "me/game", limit, ...folders);
    assert.equal(attach("6000", off).status, 1, "with no shared program yet");
    isOk(share("update"));
    const refused = {
      "a runner that runs": attach("6000", off, on),
      "a runner whose state systemd does not tell": attach("6000", off, silent),
      "a folder with no service": attach("6000", off, dirname(stranger)),
      "a limit that is no number": attach("6GB", off),
      "a repo without its owner": share("attach", "game", "6000", off),
      "a runner that has its own program": share("detach", off),
    };
    for (const [name, run] of Object.entries(refused)) {
      assert.equal(run.status, 1, name);
      assert.match(run.stderr, /^runner-share: /, name);
    }
    assert.deepEqual(readdirSync(units), []);
    assert.equal(text(off, "bin", "Runner.Listener"), "own");
  });
});
