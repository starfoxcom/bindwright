// The live-files check (helper/hooks/live-files.mjs) against local sites: the proof step, which
// files are listed and the content each must show, the address rules, the request limits, writing
// the proof file, the errors, and the command line.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { liveFiles, writeProof } from "../../helper/hooks/live-files.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..",
  "helper", "hooks", "live-files.mjs");
const PROOF = "bindwright-proof 0123456789abcdef0123456789abcdef";
const FAILURE_LIMIT = 3;
const PATHS = [
  ".env", ".env.local", ".env.production", ".env.development", ".env.backup", ".env.bak",
  ".git/HEAD", ".git/config", "backup.sql", "dump.sql", "database.sql", "db.sql",
  "backup.zip", "backup.tar.gz", "database.sqlite",
];

// Every temp folder a test made, removed once the file's tests end.
const made = [];
// Every server a test started, closed once the file's tests end.
const servers = [];
after(async () => {
  await Promise.all(servers.map(closeServer));
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function closeServer(server) {
  return new Promise((done) => {
    server.closeAllConnections?.();
    server.close(() => done());
  });
}

function tempFolder() {
  const dir = mkdtempSync(join(tmpdir(), "bw-live-"));
  made.push(dir);
  return dir;
}

// A local proof file holding the given line, and its path.
function proofFile(line = PROOF) {
  const path = join(tempFolder(), "bindwright-proof.txt");
  writeFileSync(path, line + "\n");
  return path;
}

// A local server on 127.0.0.1 that hands each request to handler. requested lists the path of
// every request it gets.
async function startSite(handler) {
  const requested = [];
  const server = createServer((req, res) => {
    requested.push(req.url);
    handler(req, res);
  });
  servers.push(server);
  await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
  return { origin: "http://127.0.0.1:" + server.address().port, requested };
}

// A handler that answers the paths in files with {status, body, headers}, and 404 for the others.
function answering(files) {
  return (req, res) => {
    const file = files[req.url] ?? { status: 404, body: "" };
    res.writeHead(file.status ?? 200, file.headers ?? {});
    res.end(file.body);
  };
}

// The files with the site's proof file added under base.
function withProof(files, base = "") {
  return { ...files, [base + "/bindwright-proof.txt"]: { body: PROOF + "\n" } };
}

// The start of a body as a test name shows it: the text in quotes, or the bytes in hex.
const showBody = (body) =>
  Buffer.isBuffer(body) ? "bytes " + body.toString("hex") : JSON.stringify(body.slice(0, 50));

test("lists the files the site serves, and never prints their contents", async () => {
  const { origin } = await startSite(answering(withProof({
    "/.env": { body: "KEY=hidden-1\n" },
    "/.git/HEAD": { body: "ref: refs/heads/main\n" },
    "/.git/config": { body: "[core]\n\tbare = false\n" },
  })));
  const result = await liveFiles(origin, proofFile());
  assert.equal(result.proof, "ok");
  assert.deepEqual(result.exposed, [".env", ".git/HEAD", ".git/config"]);
  assert.equal(JSON.stringify(result).includes("hidden-1"), false);
});

test("a single-page app that answers every path with HTML lists nothing", async () => {
  const { origin } = await startSite((req, res) => {
    res.end(req.url === "/bindwright-proof.txt" ? PROOF : "<!doctype html><p>app</p>");
  });
  const result = await liveFiles(origin, proofFile());
  assert.equal(result.proof, "ok");
  assert.deepEqual(result.exposed, []);
});

// Each way the site can answer its proof file, and the proof value that answer must give.
const ANOTHER_CODE = "bindwright-proof " + "f".repeat(32);
const PROOF_CASES = [
  ["has no proof file", answering({}), "missing"],
  ["serves another proof code",
    answering({ "/bindwright-proof.txt": { body: ANOTHER_CODE } }), "different"],
  ["answers every path with HTML", (req, res) => res.end("<!doctype html>"), "different"],
  ["refuses the request", answering({ "/bindwright-proof.txt": { status: 403 } }), "failed", 403],
  ["limits requests", answering({ "/bindwright-proof.txt": { status: 429 } }), "failed", 429],
  ["has a server error", answering({ "/bindwright-proof.txt": { status: 503 } }), "failed", 503],
  ["sends it compressed", answering({ "/bindwright-proof.txt": {
    body: gzipSync(PROOF), headers: { "content-encoding": "gzip" },
  } }), "compressed"],
];
for (const [name, handler, proof, status] of PROOF_CASES) {
  test("the proof step gives " + proof + " when the site " + name, async () => {
    const { origin, requested } = await startSite(handler);
    const result = await liveFiles(origin, proofFile());
    assert.equal(result.proof, proof);
    assert.equal(result.status, status);
    assert.deepEqual(result.exposed, []);
    assert.deepEqual(result.unanswered, []);
    assert.equal(requested.length, 1);
  });
}

// Each Location header, and the address the result gives for it. The server writes the header, so
// nothing a shell would run may come through.
const REDIRECT_CASES = [
  ["an address", "https://other.example/proof.txt", "https://other.example/proof.txt"],
  ["a query and a hash", "https://other.example/a?b=$(id)#c", "https://other.example/a"],
  ["a command in the path", "https://other.example/$(id)/`id`/'x'",
    "https://other.example/%24%28id%29/%60id%60/%27x%27"],
  ["a command in the host", "https://$(id).example/proof.txt", null],
  ["another scheme", "file:///etc/passwd", null],
  ["text that is no address", "http://[$(id)", null],
];
for (const [name, location, redirectedTo] of REDIRECT_CASES) {
  test("the proof step gives redirect for a Location with " + name, async () => {
    const { origin, requested } = await startSite(answering({
      "/bindwright-proof.txt": { status: 302, headers: { location } },
    }));
    const result = await liveFiles(origin, proofFile());
    assert.equal(result.proof, "redirect");
    assert.equal(result.redirectedTo, redirectedTo);
    assert.equal(requested.length, 1);
  });
}

// Each content rule, with its near misses: [path, body, what the path is]. A page, JSON or an empty
// body is clean; any other text that is not the file leaves the path unanswered.
const CONTENT_CASES = [
  [".env", "KEY=hidden-1\n", "exposed"],
  [".env.local", "export API_KEY = hidden-1\n", "exposed"],
  [".env", "# a comment header line\n".repeat(200) + "KEY=hidden-1\n", "exposed"],
  [".env.production", "1ABC=hidden-1\n", "unanswered"],
  [".env.development", "<html>KEY=hidden-1</html>", "clean"],
  [".env.backup", "{\"KEY\": \"hidden-1\"}", "clean"],
  [".env.bak", "", "clean"],
  [".env.bak", Buffer.from("KEY=hidden-1\n", "utf16le"), "unanswered"],
  [".env.bak", "# only a comment\n", "unanswered"],
  [".env.bak", "A-B=hidden-1\n", "unanswered"],
  [".env.bak", "no assignment here\n", "unanswered"],
  [".git/HEAD", "ref: refs/heads/main\n", "exposed"],
  [".git/HEAD", "0123456789abcdef".repeat(2) + "01234567\n", "exposed"],
  [".git/HEAD", "0123456789abcdef".repeat(4) + "\n", "exposed"],
  [".git/HEAD", "0123456789abcdef".repeat(2) + "0123456\n", "unanswered"],
  [".git/HEAD", "ref: heads/main\n", "unanswered"],
  [".git/config", "[core]\n\tbare = false\n", "exposed"],
  [".git/config", "  [core]  \n", "exposed"],
  [".git/config", "[coreutils]\n", "unanswered"],
  [".git/config", "<html>\n[core]\n", "clean"],
  ["backup.sql", "-- dump\nCREATE TABLE t (id int);", "exposed"],
  ["dump.sql", "insert into t values (1);", "exposed"],
  ["database.sql", "/* dump */\nSELECT 1;", "exposed"],
  ["db.sql", "BEGIN TRANSACTION;", "exposed"],
  ["dump.sql", "PRAGMA foreign_keys=ON;", "exposed"],
  ["dump.sql", "SET NAMES utf8;", "exposed"],
  ["backup.sql", "<html>\nDROP TABLE x", "clean"],
  ["backup.sql", "SELECT 1;\nCREATED by hand", "unanswered"],
  ["backup.zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]), "exposed"],
  ["backup.zip", Buffer.from([0x50, 0x4b, 0x05, 0x06]), "unanswered"],
  ["backup.tar.gz", Buffer.from([0x1f, 0x8b, 0x08]), "exposed"],
  ["backup.tar.gz", Buffer.from([0x1f, 0x00]), "unanswered"],
  ["database.sqlite", Buffer.from("SQLite format 3\0"), "exposed"],
  ["database.sqlite", Buffer.from("SQLite format 2\0"), "unanswered"],
];
for (const [path, body, verdict] of CONTENT_CASES) {
  test(path + " with " + showBody(body) + " is " + verdict, async () => {
    const { origin } = await startSite(answering(withProof({ ["/" + path]: { body } })));
    const result = await liveFiles(origin, proofFile());
    assert.deepEqual(result.exposed, verdict === "exposed" ? [path] : []);
    assert.deepEqual(result.unanswered, verdict === "unanswered" ? [path] : []);
  });
}

test("a site that sends every page compressed lists nothing as exposed or clean", async () => {
  const { origin } = await startSite((req, res) => {
    if (req.url === "/bindwright-proof.txt") {
      res.end(PROOF);
      return;
    }
    res.writeHead(200, { "content-encoding": "gzip" });
    res.end(gzipSync("<!doctype html><p>app</p>"));
  });
  const result = await liveFiles(origin, proofFile());
  assert.equal(result.proof, "ok");
  assert.deepEqual(result.exposed, []);
  assert.deepEqual(result.unanswered, PATHS);
});

// Each status a listed file can answer with, and whether it leaves open if the file is public.
const STATUS_CASES = [
  [401, false], [403, false], [404, false], [410, false],
  [302, true], [308, true], [400, true], [408, true], [429, true], [500, true], [503, true],
];
for (const [status, isOpen] of STATUS_CASES) {
  test("a file answered with " + status + (isOpen ? " is unanswered" : " is not public"), async () => {
    const { origin } = await startSite(answering(withProof({
      "/.git/config": { status, headers: status < 400 ? { location: "/login" } : {} },
    })));
    const result = await liveFiles(origin, proofFile());
    assert.deepEqual(result.exposed, []);
    assert.deepEqual(result.unanswered, isOpen ? [".git/config"] : []);
  });
}

// Address forms: the path given, and the folder it names.
const ADDRESS_CASES = [
  ["without a last slash", "/app", "/app"],
  ["with a last slash", "/app/", "/app"],
  ["ending in index.html, with a query and a hash", "/app/index.html?ref=1#top", "/app"],
  ["ending in a folder, with a query", "/app?ref=1", "/app"],
  ["ending in the proof file", "/app/bindwright-proof.txt", "/app"],
  ["ending in a folder with a dot in its name", "/my.site", "/my.site"],
];
for (const [name, path, folder] of ADDRESS_CASES) {
  test("the site address " + name + " checks the folder it names", async () => {
    const { origin, requested } = await startSite(answering(withProof({}, folder)));
    const result = await liveFiles(origin + path, proofFile());
    assert.equal(result.site, origin + folder + "/");
    assert.equal(result.proof, "ok");
    assert.equal(requested.length, 1 + PATHS.length);
    assert.equal(requested.every((url) => url.startsWith(folder + "/")), true);
  });
}

// Each way a site can fail every request after the proof.
const FAILING_CASES = [
  ["stops answering", () => {}],
  ["limits requests", (res) => res.writeHead(429).end()],
  ["has a server error", (res) => res.writeHead(503).end()],
];
for (const [name, fail] of FAILING_CASES) {
  test("a site that " + name + " after the proof is given up after three failures", async () => {
    const { origin, requested } = await startSite((req, res) => {
      if (req.url === "/bindwright-proof.txt") res.end(PROOF);
      else fail(res);
    });
    const result = await liveFiles(origin, proofFile(), { timeoutMs: 1000 });
    assert.deepEqual(result.exposed, []);
    assert.deepEqual(result.unanswered, PATHS);
    assert.equal(requested.length, 1 + FAILURE_LIMIT);
  });
}

test("a body that keeps streaming is cut off and judged on its first bytes", async () => {
  const { origin } = await startSite((req, res) => {
    if (req.url !== "/.env") {
      res.end(req.url === "/bindwright-proof.txt" ? PROOF : "");
      return;
    }
    res.write("KEY=hidden-1\n" + "x".repeat(2000));
    const timer = setInterval(() => res.write("x".repeat(1024)), 10);
    const stop = () => clearInterval(timer);
    res.on("close", stop);
    res.on("error", stop);
  });
  const result = await liveFiles(origin, proofFile(), { timeoutMs: 2000 });
  assert.deepEqual(result.exposed, [".env"]);
});

test("writes a proof file holding one valid line when the folder has none", () => {
  const dir = tempFolder();
  const { path, isNew } = writeProof(dir);
  assert.equal(isNew, true);
  assert.equal(path, join(dir, "bindwright-proof.txt"));
  assert.match(readFileSync(path, "utf8"), /^bindwright-proof [0-9a-f]{32}\n$/);
});

test("keeps a valid proof file that is already there, and reports it as not new", () => {
  const dir = tempFolder();
  const path = join(dir, "bindwright-proof.txt");
  const line = "bindwright-proof " + "a".repeat(32) + "\n";
  writeFileSync(path, line);
  assert.deepEqual(writeProof(dir), { path, isNew: false });
  assert.equal(readFileSync(path, "utf8"), line);
});

test("refuses a proof file holding other text and leaves it unchanged", () => {
  const dir = tempFolder();
  const path = join(dir, "bindwright-proof.txt");
  writeFileSync(path, "my notes\n");
  assert.throws(() => writeProof(dir), /other text/);
  assert.equal(readFileSync(path, "utf8"), "my notes\n");
});

test("refuses a folder that does not exist", () => {
  assert.throws(() => writeProof(join(tempFolder(), "absent")), /does not exist/);
});

// Inputs refused before any request goes out: [name, address from the origin, proof file path].
const REFUSED_CASES = [
  ["an ftp address", (origin) => origin.replace("http:", "ftp:"), () => proofFile()],
  ["an address with a password",
    (origin) => origin.replace("://", "://user:pw-1@"), () => proofFile()],
  ["a local proof file holding other text", (origin) => origin, () => proofFile("hello")],
  ["a local proof file that does not exist",
    (origin) => origin, () => join(tempFolder(), "none.txt")],
];
for (const [name, addressOf, proofOf] of REFUSED_CASES) {
  test("refuses " + name + " before any request", async () => {
    const { origin, requested } = await startSite(answering(withProof({})));
    await assert.rejects(liveFiles(addressOf(origin), proofOf()), Error);
    assert.equal(requested.length, 0);
  });
}

test("the command line prints an error as one JSON line and exits 1", () => {
  const run = spawnSync(process.execPath, [SCRIPT, "ftp://127.0.0.1/", proofFile()],
    { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(JSON.parse(run.stdout).error, /must start with http:\/\/ or https:\/\//);
});
