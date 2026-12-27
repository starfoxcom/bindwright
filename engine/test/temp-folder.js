// Temp folders for the tests, removed when the test file's process ends. Node runs each test
// file in a process of its own, so a failed test's folders go too.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made = [];
process.once("exit", () => {
  for (const folder of made) {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      // One locked folder must not keep the others from going.
      console.error(`left behind: ${folder} (${error.code})`);
    }
  }
});

/** A new empty folder in the system temp folder, its name starting with `prefix`. */
export function tempFolder(prefix) {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  made.push(folder);
  return folder;
}
