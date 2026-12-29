// Asks a live website for the few files that must never be public. It does so only when the site
// serves a proof file whose text matches one kept on this computer. A match shows that the site
// publishes this project's files, not who runs it: a clone or a fork holds the same proof file, so
// the caller confirms with the user that the site is theirs. It never prints or saves what an
// exposed file holds, only its path.
//
//   node live-files.mjs --write-proof <folder>
//   node live-files.mjs <site address> <local proof file>
//
// Prints one JSON line for /bindwright:doctor, or {"error": "..."} with exit code 1. Node 18+.
// Requests use node:http and node:https rather than fetch, so no redirect is followed and no body
// is decompressed.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PROOF_NAME = "bindwright-proof.txt";
const PROOF_LINE = /^bindwright-proof [0-9a-f]{32}$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ABSENT_STATUSES = new Set([404, 410]);
// The statuses that settle that the site keeps a file from its visitors. Any other one but 200, such
// as a redirect, a rate limit or a server error, leaves the question open.
const NOT_PUBLIC_STATUSES = new Set([401, 403, ...ABSENT_STATUSES]);
// The endings that make the last part of a site address a page rather than a folder.
const PAGE_ENDING = /\.(?:html?|php|aspx?|jsp)$/i;
const PLAIN_ORIGIN = /^https?:\/\/(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d+)?$/;
const UNSAFE_PATH_CHARS = /[^A-Za-z0-9._~%/-]/g;
const DEFAULT_TIMEOUT_MS = 10000;
// Every rule below reads only the first bytes of a reply, so a body that keeps streaming is cut
// off here instead of being read to its end. A .env file can open with a comment header of a few
// kilobytes before its first setting.
const BODY_LIMIT = 16 * 1024;
// Three failed requests in a row mean the site is down or limiting requests; sending more only
// adds load to a server that is already struggling.
const FAILURE_LIMIT = 3;
const REQUEST_HEADERS = { "User-Agent": "bindwright-doctor", "Accept-Encoding": "identity" };
const USAGE =
  "Usage: live-files.mjs --write-proof <folder>, or live-files.mjs <site address> <proof file>.";

const ENV_ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]*=/m;
const SQL_STATEMENT = /^(?:--|\/\*|create |insert |drop |set |pragma |begin\b)/im;
const GIT_CORE_SECTION = /^[ \t]*\[core\][ \t]*$/m;
const GIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SQLITE_HEADER = "SQLite format 3";

// Markup at the start means the site answered with a page, not with the file.
const opensAsMarkup = (text) => text.startsWith("<");
// A page, a JSON message or nothing at all: what a site answers for a path it has no file for.
const isNoFile = (text) => text === "" || opensAsMarkup(text) || text.startsWith("{");
const looksLikeEnv = (head, text) => !isNoFile(text) && ENV_ASSIGNMENT.test(text);
const looksLikeGitHead = (head, text) => text.startsWith("ref: refs/") || GIT_HASH.test(text);
const looksLikeGitConfig = (head, text) => !opensAsMarkup(text) && GIT_CORE_SECTION.test(text);
const looksLikeSql = (head, text) => !opensAsMarkup(text) && SQL_STATEMENT.test(text);
const startsWithBytes = (bytes) => (head) =>
  head.subarray(0, bytes.length).equals(Buffer.from(bytes));
const looksLikeZip = startsWithBytes([0x50, 0x4b, 0x03, 0x04]);
const looksLikeTarGz = startsWithBytes([0x1f, 0x8b]);
const looksLikeSqlite = (head) =>
  head.toString("latin1", 0, SQLITE_HEADER.length) === SQLITE_HEADER;

// The files checked, in the order they are requested. A path is listed as exposed only when it
// answers 200 and its first bytes look like the file, so a page that sits there is not listed.
const PROBES = [
  { path: ".env", looksLikeIt: looksLikeEnv },
  { path: ".env.local", looksLikeIt: looksLikeEnv },
  { path: ".env.production", looksLikeIt: looksLikeEnv },
  { path: ".env.development", looksLikeIt: looksLikeEnv },
  { path: ".env.backup", looksLikeIt: looksLikeEnv },
  { path: ".env.bak", looksLikeIt: looksLikeEnv },
  { path: ".git/HEAD", looksLikeIt: looksLikeGitHead },
  { path: ".git/config", looksLikeIt: looksLikeGitConfig },
  { path: "backup.sql", looksLikeIt: looksLikeSql },
  { path: "dump.sql", looksLikeIt: looksLikeSql },
  { path: "database.sql", looksLikeIt: looksLikeSql },
  { path: "db.sql", looksLikeIt: looksLikeSql },
  { path: "backup.zip", looksLikeIt: looksLikeZip },
  { path: "backup.tar.gz", looksLikeIt: looksLikeTarGz },
  { path: "database.sqlite", looksLikeIt: looksLikeSqlite },
];

// Opens the request and settles it once: with the reply, with its error, or with a timeout.
function getReply(url, timeoutMs) {
  return new Promise((resolveReply, rejectReply) => {
    let settled = false;
    let timer;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, { method: "GET", headers: REQUEST_HEADERS }, (res) =>
      readReply(req, res, (reply) => settle(resolveReply, reply),
        (error) => settle(rejectReply, error)));
    req.on("error", (error) => settle(rejectReply, error));
    timer = setTimeout(() => {
      settle(rejectReply, new Error("timeout"));
      req.destroy();
    }, timeoutMs);
    req.end();
  });
}

// Reads res until BODY_LIMIT bytes are in, then drops the connection: the reply is judged on those
// bytes alone, so a body that never ends cannot hold the request open.
function readReply(req, res, onReply, onError) {
  const chunks = [];
  let size = 0;
  const finish = () => {
    onReply({
      status: res.statusCode,
      location: res.headers.location ?? null,
      isEncoded: (res.headers["content-encoding"] ?? "identity").trim().toLowerCase() !== "identity",
      body: Buffer.concat(chunks).subarray(0, BODY_LIMIT),
    });
    req.destroy();
  };
  res.on("data", (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= BODY_LIMIT) finish();
  });
  res.on("end", finish);
  res.on("error", onError);
}

// The reply to one request, or null when it fails or times out.
async function replyOf(url, timeoutMs) {
  try {
    return await getReply(url, timeoutMs);
  } catch {
    return null;
  }
}

const percentEncode = (char) =>
  "%" + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");

// The Location header as an address without its query and hash, or null when it is not a plain web
// address. The server picks this text and the caller can pass it to a shell, so no character that a
// shell expands inside quotes is left in it.
function resolveLocation(location, asked) {
  if (location === null) return null;
  let url;
  try {
    url = new URL(location, asked);
  } catch {
    return null;
  }
  if (!PLAIN_ORIGIN.test(url.origin)) return null;
  return url.origin + url.pathname.replace(UNSAFE_PATH_CHARS, percentEncode);
}

// The proof value for the site's reply to its proof file, judged against the local proof text.
function judgeProof(reply, asked, proofText) {
  if (reply === null) return { proof: "unreachable" };
  if (REDIRECT_STATUSES.has(reply.status)) {
    return { proof: "redirect", redirectedTo: resolveLocation(reply.location, asked) };
  }
  if (ABSENT_STATUSES.has(reply.status)) return { proof: "missing" };
  if (reply.status !== 200) return { proof: "failed", status: reply.status };
  if (reply.isEncoded) return { proof: "compressed" };
  return { proof: reply.body.toString("utf8").trim() === proofText ? "ok" : "different" };
}

// The site's answer to its proof file, judged against the local proof text.
async function checkProof(site, proofText, timeoutMs) {
  const url = new URL(PROOF_NAME, site);
  return judgeProof(await replyOf(url, timeoutMs), url, proofText);
}

// Whether a request failed: no reply, a timeout, a rate limit or a server error.
function isFailure(reply) {
  return reply === null || reply.status === 408 || reply.status === 429 || reply.status >= 500;
}

// The result list a reply puts its path in, or null when the reply settles that the site does not
// serve the file. Whatever cannot be judged, such as a compressed body or a text that is neither
// the file nor a page, is unanswered, never clean.
function listFor(probe, reply) {
  if (reply !== null && NOT_PUBLIC_STATUSES.has(reply.status)) return null;
  if (reply === null || reply.status !== 200 || reply.isEncoded) return "unanswered";
  const text = reply.body.toString("utf8").trim();
  if (probe.looksLikeIt(reply.body, text)) return "exposed";
  return isNoFile(text) ? null : "unanswered";
}

// Requests each probe in turn. Stops asking after FAILURE_LIMIT failures in a row, and lists the
// rest as unanswered.
async function probeAll(site, timeoutMs) {
  const found = { exposed: [], unanswered: [] };
  let failuresInRow = 0;
  for (const probe of PROBES) {
    if (failuresInRow === FAILURE_LIMIT) {
      found.unanswered.push(probe.path);
      continue;
    }
    const reply = await replyOf(new URL(probe.path, site), timeoutMs);
    failuresInRow = isFailure(reply) ? failuresInRow + 1 : 0;
    const list = listFor(probe, reply);
    if (list !== null) found[list].push(probe.path);
  }
  return found;
}

// The address as given, checked: http or https, and no user name or password in it.
function parseSite(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw new Error("The site address is not a valid web address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The site address must start with http:// or https://.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("The site address must not hold a user name or password.");
  }
  return url;
}

// The address the checks run under: query and hash dropped, a last segment that names a page or the
// proof file cut off, and any other last segment, one with a dot in it too, made a folder.
function siteOf(address) {
  const url = parseSite(address);
  url.search = "";
  url.hash = "";
  const last = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  if (last === PROOF_NAME || PAGE_ENDING.test(last)) {
    url.pathname = url.pathname.slice(0, url.pathname.length - last.length);
  } else if (last !== "") {
    url.pathname += "/";
  }
  return url.href;
}

// The local proof file's text, trimmed. It must be a proof line, or nothing is proved.
function readProof(proofFile) {
  let text;
  try {
    text = readFileSync(proofFile, "utf8").trim();
  } catch {
    throw new Error("The local proof file " + proofFile + " cannot be read.");
  }
  if (!PROOF_LINE.test(text)) {
    throw new Error("The local proof file " + proofFile + " is not a bindwright proof file.");
  }
  return text;
}

/**
 * Creates the proof file in folder, unless a valid one is there already.
 * @param {string} folder An existing folder.
 * @returns {{path: string, isNew: boolean}} The file's path, and whether this call wrote it.
 * @throws {Error} When the folder does not exist or the file holds other text.
 */
export function writeProof(folder) {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("The folder " + folder + " does not exist.");
  }
  const path = join(folder, PROOF_NAME);
  if (!existsSync(path)) {
    const line = "bindwright-proof " + randomBytes(16).toString("hex") + "\n";
    writeFileSync(path, line, { flag: "wx" });
    return { path, isNew: true };
  }
  if (PROOF_LINE.test(readFileSync(path, "utf8").trim())) return { path, isNew: false };
  throw new Error(path + " holds other text, so it was left as it is.");
}

/**
 * Checks a live site: first its proof file, then, only if the proof is ok, the listed files.
 * @param {string} address The site's address, http or https.
 * @param {string} proofFile The local proof file written by writeProof.
 * @param {{timeoutMs?: number}} [options] The limit for each request, in milliseconds.
 * @returns {Promise<object>} site, proof, exposed and unanswered, plus redirectedTo when proof is
 *   redirect and status when it is failed.
 * @throws {Error} With a plain sentence when the address or the proof file is refused.
 */
export async function liveFiles(address, proofFile, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const site = siteOf(address);
  const proofText = readProof(proofFile);
  const verdict = await checkProof(site, proofText, timeoutMs);
  const found = verdict.proof === "ok"
    ? await probeAll(site, timeoutMs)
    : { exposed: [], unanswered: [] };
  return { site, ...verdict, ...found };
}

async function run(argv) {
  if (argv.length !== 2) throw new Error(USAGE);
  if (argv[0] === "--write-proof") return writeProof(argv[1]);
  return liveFiles(argv[0], argv[1]);
}

function isEntry() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (process.argv[1] && isEntry()) {
  try {
    console.log(JSON.stringify(await run(process.argv.slice(2))));
  } catch (error) {
    console.log(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
  }
}
