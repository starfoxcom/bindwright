// The leftover-branches tool (.github/scripts/leftover_branches.py) run against a
// stand-in for git and gh that keeps one repo's branches in a JSON state. The stand-in
// replaces only the program boundary the tool starts git and gh through; the tool's own
// code, its paging and its error handling run as shipped. Any call the tool has no
// rule for raises, so a git push could never pass.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { python } from "./python.js";
import { tempFolder } from "./temp-folder.cjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPTS = join(repo, "_core", "project-template", ".github", "scripts");
const skip = !python && "needs Python 3.8+";

// Swaps the tool's subprocess module for a fake that answers the calls it may make from
// the state file, then runs main() and exits with its return code.
const HARNESS = `import json, sys
from types import SimpleNamespace
sys.dont_write_bytecode = True  # no __pycache__ inside the shipped template
sys.path.insert(0, sys.argv[1])
import leftover_branches as tool
with open(sys.argv[2], encoding="utf-8") as f:
    state = json.load(f)

def page_of_refs(cursor):
    start = int(cursor or 0)
    nodes = state["branches"][start:start + 2]  # two refs a page, so paging really runs
    end = start + len(nodes)
    return {"pageInfo": {"hasNextPage": end < len(state["branches"]), "endCursor": str(end)},
            "nodes": nodes}

def answer_graphql(variables):
    query = variables["query"]
    if "refs(" in query:
        repository = {"defaultBranchRef": {"name": state["default"]},
                      "refs": page_of_refs(variables.get("cursor"))}
        return {"viewer": {"login": state["viewer"]}, "repository": repository}
    if "pullRequests(" in query:
        numbers = state["based"].get(variables["branch"], [])
        pulls = {"totalCount": len(numbers), "nodes": [{"number": n} for n in numbers[:1]]}
        return {"repository": {"pullRequests": pulls}}
    raise RuntimeError("unexpected query: " + query[:60])

def graphql_variables(args):
    variables = {}
    for flag, pair in zip(args[3::2], args[4::2]):
        if flag != "-f":
            raise RuntimeError("gh api graphql called with " + flag)
        key, value = pair.split("=", 1)
        variables[key] = value
    return variables

def answer(args):
    if args == ["git", "remote", "get-url", "origin"]:
        return state["remote"] + "\\n"
    if args[:3] == ["gh", "repo", "view"]:
        return state["nameWithOwner"] + "\\n"
    if args[:3] == ["gh", "api", "graphql"]:
        return json.dumps({"data": answer_graphql(graphql_variables(args))})
    raise RuntimeError("unexpected call: " + " ".join(args[:4]))

def fake_run(args, capture_output=True, text=True, encoding="utf-8"):
    if state.get("gh_error") and args[:3] == ["gh", "api", "graphql"]:
        return SimpleNamespace(returncode=1, stdout="", stderr=state["gh_error"])
    return SimpleNamespace(returncode=0, stdout=answer(args), stderr="")

tool.subprocess = SimpleNamespace(run=fake_run)
raise SystemExit(tool.main([]))
`;

const VIEWER = "alex";
const TIP = "a".repeat(40);
const OLD_TIP = "b".repeat(40);

function pull(number, state, { head = TIP, author = VIEWER } = {}) {
  return { number, state, headRefOid: head, author: author === null ? null : { login: author } };
}

function ref(name, pulls = [], { tip = TIP, total, protection = null, rules = [] } = {}) {
  return {
    name,
    target: { oid: tip },
    branchProtectionRule: protection,
    rules: { nodes: rules.map((type) => ({ type })) },
    associatedPullRequests: { totalCount: total ?? pulls.length, nodes: pulls },
  };
}

function runTool(state) {
  const path = join(tempFolder("leftover-branches-"), "state.json");
  writeFileSync(path, JSON.stringify({
    viewer: VIEWER,
    remote: "https://github.com/acme/app.git",
    nameWithOwner: "acme/app",
    default: "main",
    based: {},
    branches: [ref("main", [pull(1, "MERGED")])],
    ...state,
  }));
  const out = spawnSync(python, ["-c", HARNESS, SCRIPTS, path], { encoding: "utf8" });
  // Python prints CRLF on Windows; the tool's text is the same either way.
  return { status: out.status, stdout: out.stdout.replace(/\r\n/g, "\n"), stderr: out.stderr };
}

const safeLines = (number, state, name) => [
  `  PR #${number} (${state}): ${name}`,
  `    git push --force-with-lease=${name}:${TIP} origin --delete ${name}`,
];

// One row per rule of the sorting, in the order the tool applies them.
const ROWS = [
  { name: "a closed pull request's branch is safe to delete",
    branches: [ref("feature/closed", [pull(754, "CLOSED")])],
    lines: safeLines(754, "closed", "feature/closed") },
  { name: "a merged pull request's branch is safe to delete",
    branches: [ref("feature/merged", [pull(760, "MERGED")])],
    lines: safeLines(760, "merged", "feature/merged") },
  { name: "a branch with an open pull request beside a closed one is not listed",
    branches: [ref("feature/reopened", [pull(771, "OPEN"), pull(770, "CLOSED")])],
    absent: ["feature/reopened"] },
  { name: "a branch with no pull request is not listed",
    branches: [ref("feature/never-pr")],
    absent: ["feature/never-pr"] },
  { name: "a branch that moved after its pull request closed stays",
    branches: [ref("feature/moved", [pull(780, "MERGED", { head: OLD_TIP })])],
    lines: ["  PR #780 (merged): feature/moved: it moved after the pull request closed"] },
  { name: "a branch whose pull request someone else opened stays",
    branches: [ref("feature/theirs", [pull(790, "CLOSED", { author: "bob" })])],
    lines: ["  PR #790 (closed): feature/theirs: the signed-in account did not open the pull request"] },
  { name: "a branch whose author's account was deleted stays",
    branches: [ref("feature/ghost", [pull(791, "CLOSED", { author: null })])],
    lines: ["  PR #791 (closed): feature/ghost: the signed-in account did not open the pull request"] },
  { name: "the base of another pull request stays",
    branches: [ref("feature/base", [pull(800, "CLOSED")])],
    based: { "feature/base": [805] },
    lines: ["  PR #800 (closed): feature/base: "
      + "pull request #805 targeted it, so it may be long-lived"] },
  { name: "a branch with classic branch protection is not listed",
    branches: [ref("release/1.0", [pull(810, "MERGED")], { protection: { id: "rule-1" } })],
    absent: ["release/1.0"] },
  { name: "a branch under a ruleset's DELETION rule is not listed",
    branches: [ref("feature/ruled", [pull(811, "CLOSED")], { rules: ["DELETION"] })],
    absent: ["feature/ruled"] },
  { name: "a branch under a ruleset's PULL_REQUEST rule is not listed",
    branches: [ref("feature/gated", [pull(813, "CLOSED")], { rules: ["PULL_REQUEST"] })],
    absent: ["feature/gated"] },
  { name: "the default branch is not listed",
    branches: [ref("trunk-default", [pull(812, "CLOSED")])],
    default: "trunk-default",
    absent: ["trunk-default"] },
  { name: "a name holding a semicolon is never printed raw",
    branches: [ref("feature/a;b", [pull(820, "CLOSED")])],
    lines: ["  PR #820 (closed): a branch whose name needs quoting: "
      + "its name needs quoting in a shell"],
    absent: ["feature/a;b"] },
  { name: "a name holding a command substitution is never printed raw",
    branches: [ref("feature/$(touch x)", [pull(821, "CLOSED")])],
    lines: ["  PR #821 (closed): a branch whose name needs quoting: "
      + "its name needs quoting in a shell"],
    absent: ["$(touch x)", "touch"] },
  { name: "an unsafe name that moved is hidden like any other unsafe name",
    branches: [ref("feature/q$(id)", [pull(822, "CLOSED", { head: OLD_TIP })])],
    lines: ["  PR #822 (closed): a branch whose name needs quoting: "
      + "it moved after the pull request closed"],
    absent: ["$(id)"] },
  { name: "a branch named 123 is safe to delete",
    branches: [ref("123", [pull(830, "CLOSED")])],
    lines: safeLines(830, "closed", "123") },
  { name: "a branch with more than 20 pull requests stays",
    branches: [ref("feature/busy", Array.from({ length: 20 }, (_, i) => pull(900 - i, "CLOSED")),
      { total: 21 })],
    lines: ["  PR #900 (closed): feature/busy: "
      + "more than 20 pull requests came from it, so it looks long-lived"] },
];

for (const row of ROWS) {
  test(row.name, { skip }, () => {
    const out = runTool({ branches: [ref("main", [pull(1, "MERGED")]), ...row.branches],
      based: row.based ?? {}, default: row.default ?? "main" });
    assert.equal(out.status, 0, out.stderr);
    const lines = out.stdout.split("\n");
    for (const line of row.lines ?? []) assert.ok(lines.includes(line), out.stdout);
    for (const text of row.absent ?? []) assert.ok(!out.stdout.includes(text), out.stdout);
  });
}

test("a reused name is safe when its newest closed pull request matches the tip", { skip }, () => {
  const out = runTool({ branches: [ref("feature/reused", [
    pull(841, "CLOSED"),
    pull(840, "CLOSED", { head: OLD_TIP }),
  ])] });
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.split("\n").includes(safeLines(841, "closed", "feature/reused")[0]));
});

test("every branch is judged across several pages of refs", { skip }, () => {
  const names = ["feature/p1", "feature/p2", "feature/p3", "feature/p4", "feature/p5"];
  const branches = names.map((name, i) => ref(name, [pull(950 + i, "CLOSED")]));
  branches.push(ref("feature/p-open", [pull(960, "OPEN")]));
  const out = runTool({ branches: [ref("main", [pull(1, "MERGED")]), ...branches] });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^5 branches are left over/);
  for (const [i, name] of names.entries()) {
    assert.ok(out.stdout.includes(`  PR #${950 + i} (closed): ${name}`), out.stdout);
  }
  assert.ok(!out.stdout.includes("feature/p-open"), out.stdout);
});

test("no leftover branches says so and exits 0", { skip }, () => {
  const out = runTool({ branches: [ref("feature/open", [pull(850, "OPEN")])] });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, "No branches are left over from closed pull requests.\n");
});

test("a failing gh call exits 1 with one line and no traceback", { skip }, () => {
  const out = runTool({ gh_error: "HTTP 502: Bad Gateway\nretry later" });
  assert.equal(out.status, 1);
  assert.equal(out.stdout, "");
  assert.equal(out.stderr.trim().split("\n").length, 1, out.stderr);
  assert.ok(out.stderr.startsWith("gh api graphql failed: HTTP 502"), out.stderr);
  assert.ok(!out.stderr.includes("Traceback"), out.stderr);
});
