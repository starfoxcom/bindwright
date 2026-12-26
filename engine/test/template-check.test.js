// The pre-screen check that lists a PR's unedited template files: it renders
// the setup with the release the base's helper pin names and the base's
// answers, lists only the changed files equal to that render and the lines an
// edited Markdown file kept from it, and lists nothing, with its reason,
// when the base has no pin, the pin is older than
// the base's record, the download fails, or the wheel does not match the pin's
// hash. Nothing in the PR's head steers the render.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bind } from "../bind.js";
import { defaults } from "../model.js";
import { python } from "./python.js";
import "./quiet-git.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHECK = join(repo, "_core", "project-template", ".github", "review-checks");
const VERSION = readFileSync(join(repo, "VERSION"), "utf8").trim().replace(/^v+/, "");
const RELEASES = "https://github.com/starfoxcom/bindwright/releases/download";
const URL = `${RELEASES}/v${VERSION}/bindwright-${VERSION}-py3-none-any.whl`;
const ANSWERS = defaults({ team: true });
const UNEDITED = ".claude/rules/git.md";
const EDITED = ".claude/rules/testing.md";
const EDITED_CODE = ".github/scripts/size_check.py";
const OWN_LINE = "A line of the project's own.";

const git = (cwd, ...args) => {
  // autocrlf off: the line-ending rows need each file committed byte for byte.
  const config = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false"];
  const r = spawnSync("git", [...config, ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

// A wheel laid out as the release's: the engine, the templates and VERSION under bindwright/.
function buildWheel(folder) {
  const wheel = join(folder, "helper.whl");
  const pack = [
    "import os, sys, zipfile",
    "src, out = sys.argv[1], sys.argv[2]",
    "with zipfile.ZipFile(out, 'w') as z:",
    "    z.write(os.path.join(src, 'VERSION'), 'bindwright/VERSION')",
    "    for top in ('engine', '_core'):",
    "        for d, _, names in os.walk(os.path.join(src, top)):",
    "            for n in names:",
    "                p = os.path.join(d, n)",
    "                parts = os.path.relpath(p, src).split(os.sep)",
    "                if not {'test', 'tests', 'types', 'node_modules'} & set(parts):",
    "                    z.write(p, 'bindwright/' + os.path.relpath(p, src).replace(os.sep, '/'))",
  ].join("\n");
  const r = spawnSync(python, ["-c", pack, repo, wheel], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return wheel;
}

// A PR's merge commit: the base holds the answers, the head changes two rendered
// files (one left as rendered, one edited) and pins the wheel. `baseEnding` gives the
// base an older copy of the unedited file; `headEnding` sets the head copy's line endings.
let rendering;
function render() {
  const readFile = async (p) => readFileSync(join(repo, p), "utf8");
  const coreFiles = JSON.parse(readFileSync(join(repo, "engine", "core-files.json"), "utf8"));
  rendering ??= bind(ANSWERS, { readFile, coreFiles, year: 2026, version: VERSION });
  return rendering;
}

// A helper pin as setup writes it; `null` leaves the file out.
const putPin = (root, pin) => {
  if (!pin) return;
  put(root, ".bindwright/helper.json", JSON.stringify({ version: pin.version, python: { sha256: pin.sha256 } }));
};

async function pullRequest(folder, digest, row) {
  const { headVersion = VERSION, baseVersion = VERSION, headEnding = "lf", baseEnding = null } = row;
  const ending = (text, kind) =>
    kind === "crlf" ? text.replace(/\r?\n/g, "\r\n") : kind === "mixed" ? text.replace("\n", "\r\n") : text;
  const pin = { version: VERSION, sha256: digest };
  const { basePin = pin, headPin = basePin } = row;
  const rendered = await render();
  const root = join(folder, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  put(root, ".bindwright/project.json", JSON.stringify(ANSWERS));
  put(root, ".bindwright/pristine.json", JSON.stringify({ version: baseVersion, year: 2026, files: {} }));
  putPin(root, basePin);
  put(root, "README.md", "base\n");
  if (baseEnding) put(root, UNEDITED, ending(rendered.get(UNEDITED) + "An older line.\n", baseEnding));
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "checkout", "-q", "-b", "pr");
  put(root, UNEDITED, ending(rendered.get(UNEDITED), headEnding));
  const append = (text) => text + `\n${OWN_LINE}\n`;
  put(root, EDITED, (row.edit ?? append)(rendered.get(EDITED)));
  put(root, EDITED_CODE, rendered.get(EDITED_CODE) + "\n# A line of the project's own.\n");
  put(root, ".bindwright/pristine.json", JSON.stringify({ version: headVersion, year: 2026, files: {} }));
  putPin(root, headPin);
  git(root, "add", "-A");
  if (row.headLink) {
    // A symbolic link whose target string is the render: git shows the target as its text.
    const blob = git(root, "hash-object", "-w", UNEDITED);
    git(root, "update-index", "--cacheinfo", `120000,${blob},${UNEDITED}`);
  }
  git(root, "commit", "-q", "-m", "update");
  // The merge commit is built from objects alone, so no checkout ever writes a link to disk:
  // a link whose target is a whole file is past what a filesystem allows. The merged tree is the
  // PR's own, unless the row has the base change the edited file too.
  let tree = "pr^{tree}";
  if (row.isMovedByBase) {
    put(root, EDITED, `A line the base gained.\n${git(root, "show", `pr:${EDITED}`)}\n`);
    git(root, "add", EDITED);
    tree = git(root, "write-tree");
  }
  const merge = git(root, "commit-tree", tree, "-p", "main", "-p", "pr", "-m", "merge");
  git(root, "update-ref", "--no-deref", "HEAD", merge);
  put(folder, "files.txt", [UNEDITED, EDITED, EDITED_CODE, ".bindwright/pristine.json"].join("\n") + "\n");
  return root;
}

// The download is swapped for the local wheel, and refuses any URL but the release's own.
function runCheck(root, folder, wheel) {
  const script = [
    "import sys",
    "sys.path.insert(0, sys.argv[1])",
    "import bindwright_templates as check",
    "def download(url):",
    "    if url != sys.argv[4]:",
    "        raise OSError('asked for ' + url)",
    "    return open(sys.argv[3], 'rb').read()",
    "check.download = download",
    "sys.exit(check.main([sys.argv[2]]))",
  ].join("\n");
  // -B: importing the check from the template folder must leave no bytecode cache there.
  const args = ["-B", "-c", script, CHECK, join(folder, "files.txt"), wheel, URL];
  const r = spawnSync(python, args, { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

const CASES = [
  {
    name: "the recorded release lists only the unedited file",
    listed: [UNEDITED],
  },
  {
    name: "a copy in the CRLF endings the base already used is listed",
    baseEnding: "crlf",
    headEnding: "crlf",
    listed: [UNEDITED],
  },
  {
    name: "a PR that only adds carriage returns lists nothing",
    baseEnding: "lf",
    headEnding: "crlf",
  },
  {
    name: "a base copy with one CRLF line does not license a CRLF head",
    baseEnding: "mixed",
    headEnding: "crlf",
  },
  {
    name: "a symbolic link whose target string is the render lists nothing",
    headLink: true,
  },
  {
    name: "a head record naming no release still lists against the base's pin",
    headVersion: "dev",
    listed: [UNEDITED],
  },
  {
    name: "a PR into a branch whose pin moved ahead of its record lists against the pin",
    baseVersion: "0.1.0",
    headVersion: "0.1.0",
    listed: [UNEDITED],
  },
  {
    name: "a failed download lists nothing",
    missingWheel: true,
    reason: "the wheel download failed",
  },
  {
    name: "a release older than the base's record lists nothing",
    baseVersion: "999.0.0",
    reason: `the base pins Bindwright ${VERSION}, older than its record's 999.0.0`,
  },
  {
    name: "a wheel that does not match the pin lists nothing",
    basePin: { version: VERSION, sha256: "0".repeat(64) },
    reason: "the downloaded wheel does not match the hash in .bindwright/helper.json",
  },
  {
    name: "a base with no pin lists nothing",
    basePin: null,
    reason: "the base has no .bindwright/helper.json",
  },
  {
    name: "a base pin naming no release lists nothing",
    basePin: { version: "dev", sha256: "0".repeat(64) },
    reason: "the base's .bindwright/helper.json records no Bindwright release",
  },
  {
    name: "a base pin with a malformed hash lists nothing",
    basePin: { version: VERSION, sha256: "xyz" },
    reason: `the base's .bindwright/helper.json records no wheel hash for Bindwright ${VERSION}`,
  },
  {
    name: "an update PR whose head records and pins a newer release lists against the base's pin",
    headVersion: "999.0.0",
    headPin: { version: "999.0.0", sha256: "0".repeat(64) },
    listed: [UNEDITED],
  },
  {
    name: "an edited Markdown file lists the lines on both sides of a changed one",
    listed: [UNEDITED],
    edit: (text) => text.replace(/^A test is code .*$/m, OWN_LINE),
    kept: (lines) => `1-${lines.indexOf(OWN_LINE) - 1}, ${lines.indexOf(OWN_LINE) + 3}-${lines.length - 1}`,
  },
  {
    name: "a Markdown file with no line of the render lists nothing",
    listed: [UNEDITED],
    edit: () => `${OWN_LINE}\n\n${OWN_LINE}\n`,
    kept: () => null,
  },
  {
    name: "a file the base changed too lists no lines, since the PR's own copy numbers them otherwise",
    listed: [UNEDITED],
    isMovedByBase: true,
    kept: () => null,
  },
  {
    name: "an edited file too long to align gets the normal review",
    listed: [UNEDITED],
    edit: (text) => text + `${OWN_LINE}\n`.repeat(2000),
    kept: () => null,
  },
];

// The lines an edited file keeps when a row only appends to it: all but its own last two.
const keptByDefault = (lines) => `1-${lines.length - 3}`;

// One wheel for every row: packing the templates is the slow part.
let shared;
function sharedWheel() {
  if (!shared) {
    const folder = mkdtempSync(join(tmpdir(), "template-wheel-"));
    const wheel = buildWheel(folder);
    shared = { folder, wheel, digest: createHash("sha256").update(readFileSync(wheel)).digest("hex") };
  }
  return shared;
}
after(() => shared && rmSync(shared.folder, { recursive: true, force: true }));

for (const row of CASES) {
  test(`template check: ${row.name}`, { skip: !python && "needs Python 3.8+" }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "template-check-"));
    try {
      const { wheel, digest } = sharedWheel();
      const root = await pullRequest(folder, digest, row);
      const out = runCheck(root, folder, row.missingWheel ? join(folder, "missing.whl") : wheel);
      const entries = out.split(/\r?\n/).filter((l) => l.startsWith("- ")).map((l) => l.slice(2));
      const lines = git(root, "show", `pr:${EDITED}`).concat("\n").split("\n");
      const kept = row.reason ? null : (row.kept ?? keptByDefault)(lines);
      const expected = [...(row.listed ?? []), ...(kept ? [`${EDITED}: lines ${kept}`] : [])];
      assert.deepEqual(entries, expected, out);
      if (row.reason) assert.ok(out.includes(row.reason), out);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
}

test("template check: a long line list ends between files", { skip: !python && "needs Python 3.8+" }, () => {
  const script = "import sys; sys.path.insert(0, sys.argv[1]); import bindwright_templates as check; "
    + "print('\\n'.join(check.line_list([('longer.md', [(10, 120)]), ('b.md', [(1, 2), (4, 4)])], 24)))";
  const r = spawnSync(python, ["-B", "-c", script, CHECK], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  const note = "(edited files not listed for length, which get the normal review: 1)";
  assert.deepEqual(lines, ["- b.md: lines 1-2, 4", note]);
});

test("template check: the file list splits on newlines alone", { skip: !python && "needs Python 3.8+" }, () => {
  const folder = mkdtempSync(join(tmpdir(), "template-list-"));
  try {
    // A form feed and the Unicode line breaks are characters of a name, not breaks between names.
    const names = ["docs/a\u2028b.md", "docs/c\fd.md", "docs/e\u0085f.md", "docs/g\u2029h.md"];
    put(folder, "files.txt", names.join("\n") + "\n");
    const script = "import json, sys; sys.path.insert(0, sys.argv[1]); import bindwright_templates as check; "
      + "print(json.dumps(check.changed_files(sys.argv[2])))";
    const r = spawnSync(python, ["-B", "-c", script, CHECK, join(folder, "files.txt")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), names);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
