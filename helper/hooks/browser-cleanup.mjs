// Stops the headless browsers layout-check.mjs starts, on every way a run can end. Each run
// gives its browser a profile folder of its own, named layout-check-<start ms>-<random>, and
// every process of that browser carries `--user-data-dir=<folder>` on its command line, so a
// browser left by a run that was cut off is found by its folder alone.

import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export const PROFILE_PREFIX = "layout-check-";
// Every run ends well within this, so an older profile belongs to a run that was cut off.
export const STALE_AFTER_MS = 10 * 60 * 1000;
// The Windows process query can pass 15 s on a busy machine, and a query cut off reads as no browsers.
const LIST_TIMEOUT_MS = 60000;

/** The profile folder's name for a run started at `startMs`, before mkdtemp's random end. */
export function profilePrefix(startMs) {
  return `${PROFILE_PREFIX}${startMs}-`;
}

// mkdtemp ends a name with six letters or digits. A profile named before the start time was
// part of the name is always stale; a folder named any other way is not a profile.
const PROFILE_NAME = /^layout-check-(\d+)-[A-Za-z0-9]{6}$/;
const UNDATED_PROFILE_NAME = /^layout-check-[A-Za-z0-9]{6}$/;

/** True for the name of a layout-check profile older than STALE_AFTER_MS at `nowMs`. */
export function isStaleProfile(name, nowMs) {
  if (UNDATED_PROFILE_NAME.test(name)) return true;
  const match = PROFILE_NAME.exec(name);
  return match !== null && nowMs - Number(match[1]) > STALE_AFTER_MS;
}

/**
 * True when `commandLine` passes `folder` as the browser profile, not a longer path. Quotes
 * are dropped first, since Windows quotes a path with spaces in either of two places, and the
 * case is ignored, since Windows paths ignore it; the random end of the name keeps two
 * profiles apart either way.
 */
export function usesProfile(commandLine, folder) {
  const line = commandLine.replaceAll('"', "").toLowerCase();
  const flag = `--user-data-dir=${folder}`.toLowerCase();
  for (let at = line.indexOf(flag); at !== -1; at = line.indexOf(flag, at + 1)) {
    const next = line[at + flag.length];
    if (next === undefined || next === " ") return true;
  }
  return false;
}

function parseProcessLines(text, pattern) {
  const processes = [];
  for (const line of text.split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (match) processes.push({ pid: Number(match[1]), commandLine: match[2] });
  }
  return processes;
}

/** The running processes whose command line names a layout-check profile; [] when unreadable. */
export function browserProcesses(platform = process.platform) {
  const run = platform === "win32"
    // Windows PowerShell writes the console's code page unless told otherwise, which would
    // garble a profile path under a user name with accents.
    ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; "
        + "Get-CimInstance Win32_Process -Filter \"CommandLine LIKE '%layout-check-%'\" | "
        + "ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"]]
    // One -o per column, since POSIX reads everything after a column's `=` as its header, and -ww
    // so an exported COLUMNS does not cut the command line short.
    : ["ps", ["-ax", "-ww", "-o", "pid=", "-o", "args="]];
  const listed = spawnSync(run[0], run[1], { encoding: "utf8", timeout: LIST_TIMEOUT_MS });
  if (listed.status !== 0 || !listed.stdout) return [];
  const pattern = platform === "win32" ? /^(\d+)\t(.*)$/ : /^\s*(\d+)\s+(.*)$/;
  return parseProcessLines(listed.stdout, pattern).filter((p) => p.commandLine.includes(PROFILE_PREFIX));
}

/** True while the process `pid` runs. */
export function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Resolves once `pid` has exited, or after `ms`, whichever comes first. */
export async function waitWhileRunning(pid, ms) {
  const deadline = Date.now() + ms;
  while (isRunning(pid) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
}

// A run stopped by one of these still stops its browser; the exit code is 128 + the signal.
const STOP_SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

/** Runs `stop` and exits when the process gets a stop signal; returns the call that undoes it. */
export function stopOnSignals(stop) {
  const handlers = Object.entries(STOP_SIGNALS).map(([signal, code]) => {
    const handler = () => {
      stop();
      process.exit(code);
    };
    process.once(signal, handler);
    return [signal, handler];
  });
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

/** Kills `pid` and, on Windows, every process it started. */
export function killTree(pid, platform = process.platform) {
  if (platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", timeout: LIST_TIMEOUT_MS });
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** Removes a profile folder; one the OS still holds open is left to its temp cleaner. */
export function removeProfile(folder) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Still locked by a process that is exiting.
  }
}

/** Kills every process that uses `folder` as its profile, then removes the folder. */
export function stopProfile(folder, processes = browserProcesses()) {
  for (const { pid, commandLine } of processes) {
    if (usesProfile(commandLine, folder)) killTree(pid);
  }
  removeProfile(folder);
}

/**
 * Stops a browser whose own process id is `pid` and removes its profile. On Windows its
 * process tree goes with it; on Linux and macOS Chromium's helper processes outlive a killed
 * browser, so every process that uses the profile is stopped too.
 */
export function stopBrowserProcesses(pid, folder, platform = process.platform) {
  if (isRunning(pid)) killTree(pid, platform);
  if (platform === "win32") removeProfile(folder);
  else stopProfile(folder);
}

/**
 * Stops the browsers of runs that were cut off and removes their profiles: every
 * layout-check profile in `tempFolder` older than STALE_AFTER_MS. Returns the folders removed.
 * A run still in progress has a fresh profile and is left alone.
 */
export function sweepStaleProfiles(tempFolder, nowMs = Date.now(), list = browserProcesses) {
  let names;
  try {
    names = readdirSync(tempFolder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isStaleProfile(entry.name, nowMs))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  if (names.length === 0) return [];
  const processes = list();
  const folders = names.map((name) => join(tempFolder, name));
  for (const folder of folders) stopProfile(folder, processes);
  return folders;
}
