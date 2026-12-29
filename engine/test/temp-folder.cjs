// Temp folders for the engine's and the mods' Node tests, removed when the test file's process
// ends. Node runs each test file in a process of its own, so a failed test's folders go too.
// CommonJS, so the mods' specs can require it; it sits here because `mods/` ships to users.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const made = [];
process.once("exit", () => {
  for (const folder of made) {
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      // One locked folder must not keep the others from going.
      console.error(`left behind: ${folder} (${error.code})`);
    }
  }
});

/** A new empty folder in the system temp folder, its name starting with `prefix`. */
function tempFolder(prefix) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(folder);
  return folder;
}

module.exports = { tempFolder };
