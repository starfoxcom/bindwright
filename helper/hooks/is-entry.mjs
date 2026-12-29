// Whether a script was started directly, as `node <script>`, or only imported by another one.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Whether the module at moduleUrl is the script node was started with, also through a link.
 * @param {string} moduleUrl The caller's own import.meta.url.
 * @returns {boolean} False when it was imported, or when node was started without a script.
 */
export function isEntry(moduleUrl) {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
}
