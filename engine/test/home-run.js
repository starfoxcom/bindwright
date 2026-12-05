// Runs engine/home.py against a throwaway home folder, never the real one.

import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { python } from "./python.js";

export const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
export const skip = !python && "needs Python 3.8+";

/** Calls `fn` with a new empty home folder and deletes the folder afterwards, whatever `fn` does. */
export function withHome(fn) {
  const home = mkdtempSync(join(tmpdir(), "bw-home-"));
  try {
    return fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Runs one home.py command on the home folder `dir`; `out` is its parsed JSON answer. */
export function home(dir, ...args) {
  return homeWithEnv({}, dir, ...args);
}

/** As `home`, with `env` laid over the process environment. */
export function homeWithEnv(env, dir, ...args) {
  const options = { encoding: "utf8", env: { ...process.env, ...env } };
  const r = spawnSync(python, [join(engine, "home.py"), ...args, "--home", dir], options);
  return { status: r.status, out: JSON.parse(r.stdout), stderr: r.stderr };
}
