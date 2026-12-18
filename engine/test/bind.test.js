import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { bind, STAGING, ANSWERS } from "../bind.js";
import {
  defaults, expandAnswers, flagsFor, valuesFor, DEFERRED, CODE_RESEARCH_TOOLS, PRECOMMIT_MANAGERS, ARCHITECTURES,
} from "../model.js";
import { listCore } from "../list-core.js";
import { withoutGithub } from "./code-host.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readFile = async (p) => readFileSync(join(repo, p), "utf8");
const coreFiles = JSON.parse(readFileSync(join(repo, "engine", "core-files.json"), "utf8"));
const run = (answers) => bind(answers, { readFile, coreFiles, year: 2026 });

// Answers using one code-research tool; the custom one needs a name and URL.
function withTool(answers, tool) {
  answers.advanced.codeResearch = tool;
  answers.advanced.codeResearchCustom = tool === "custom" ? { name: "My Tool.v2+", url: "https://example.com/my-tool" } : null;
  return answers;
}

function assertClean(files) {
  for (const [path, text] of files) {
    assert.ok(!text.includes("<!-- TOGGLE:"), `${path} still has a toggle marker`);
    for (const [, name] of text.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)) {
      assert.ok(DEFERRED.has(name), `${path} has unfilled {{${name}}}`);
    }
  }
}

test("core-files.json matches _core/project-template", () => {
  assert.deepEqual(coreFiles, listCore(), "run: node engine/list-core.js");
});

for (const team of [false, true]) {
  for (const client of [false, true]) {
    test(`team=${team} client=${client} binds cleanly`, async () => {
      const files = await run(defaults({ team, client }));
      assertClean(files);
      assert.ok(files.has(`${STAGING}CLAUDE.md`));
      assert.ok(files.has(".claude/rules/git.md"));
      assert.equal(files.has(".claude/rules/collaboration.md"), team);
      assert.equal(files.has(`${STAGING}CONTRIBUTING.md`), team);
      assert.equal(files.has(`${STAGING}LICENSE`), !client);
      const namesLicense = [...files.values()].some((text) => text.includes("LICENSE"));
      assert.equal(namesLicense, !client, "the files name LICENSE only when it ships");
      assert.equal(files.has(".claude/rules/confidentiality.md"), client);
      assert.ok(![...files.keys()].some((p) => p.endsWith(".template")), "no .template names remain");
    });
  }
}

test("someone else's public project ships no confidentiality rule and no audit trail", async () => {
  const a = defaults({ team: true, client: true, isPrivate: false });
  const files = await run(a);
  assert.ok(!files.has(".claude/rules/confidentiality.md"));
  assert.ok(!files.has(`${STAGING}LICENSE`));
  assert.equal(flagsFor(a).audit_trail_commits, false);
});

test("answers saved without a private key bind as private = client", async () => {
  // The saved answers file echoes the answers, so it is the one file that differs.
  const withoutAnswers = (files) => new Map([...files].filter(([path]) => path !== ANSWERS));
  for (const client of [false, true]) {
    const saved = defaults({ team: true, client });
    delete saved.private;
    assert.deepEqual(withoutAnswers(await run(saved)), withoutAnswers(await run({ ...saved, private: client })));
  }
});

test("my own project licenses by visibility: private is Proprietary, public is MIT", async () => {
  for (const [isPrivate, words] of [[true, "All rights reserved"], [false, "MIT License"]]) {
    const files = await run(defaults({ isPrivate }));
    assert.ok(files.get(`${STAGING}LICENSE`).includes(words), `private=${isPrivate}`);
    assert.ok(!files.has(".claude/rules/confidentiality.md"), `private=${isPrivate}`);
  }
});

test("every code-research tool binds cleanly", async () => {
  for (const tool of Object.keys(CODE_RESEARCH_TOOLS)) {
    assertClean(await run(withTool(defaults({ team: true }), tool)));
  }
});

test("every pre-commit manager lands its config file", async () => {
  const profiles = JSON.parse(await readFile("_core/project-template/precommit/precommit-profiles.json"));
  for (const pc of PRECOMMIT_MANAGERS) {
    const a = defaults({ team: true });
    a.advanced.precommit = pc;
    const files = await run(a);
    assertClean(files);
    for (const { config_filename: config } of [profiles[pc], ...(profiles[pc].extra_files ?? [])]) {
      assert.ok(files.has(config), `${pc} config ${config} missing`);
    }
  }
});

// Every file a manager's profile writes, joined: husky keeps one git hook per file.
function managerConfig(files, profile) {
  return [profile, ...(profile.extra_files ?? [])].map((f) => files.get(f.config_filename)).join("\n");
}

// commit-msg.test.js runs each manager's commit message check itself; this one holds that the bind ships it.
test("every manager ships the commit message check, and the size check with it on", async () => {
  const profiles = JSON.parse(await readFile("_core/project-template/precommit/precommit-profiles.json"));
  for (const pc of PRECOMMIT_MANAGERS) {
    for (const codeSizeCheck of [true, false]) {
      const a = defaults({ team: true });
      Object.assign(a.advanced, { precommit: pc, codeSizeCheck });
      const config = managerConfig(await run(a), profiles[pc]);
      assert.ok(config.includes("git stripspace --strip-comments"), `${pc}: commit message check`);
      assert.equal(config.includes(".github/scripts/size_check.py"), codeSizeCheck, `${pc}: size check`);
      // Stock macOS and Debian have no `python`, only `python3`.
      assert.ok(!config.includes("python .github/"), `${pc}: the size check needs a Python lookup`);
    }
  }
});

test("architecture choice ships exactly one rule file", async () => {
  for (const arch of ARCHITECTURES.filter((x) => x !== "none")) {
    const a = defaults();
    a.advanced.architecture = arch;
    const files = await run(a);
    assert.ok(files.has(".claude/rules/architecture.md"));
    assert.ok(![...files.keys()].some((p) => p.startsWith(".claude/rules/architecture/")));
  }
});

test("turning AI review off drops the workflows", async () => {
  const a = defaults({ team: true });
  a.advanced.aiReview = false;
  const files = await run(a);
  assertClean(files);
  assert.ok(!files.has(".github/workflows/claude-code-review.yml"));
  assert.ok(!files.has(".github/workflows/claude.yml"));
});

test("trunk branching binds cleanly", async () => {
  const a = defaults();
  a.advanced.branching = "trunk";
  assertClean(await run(a));
});

test("license body is filled with holder and year", async () => {
  const a = defaults();
  a.project.licenseHolder = "Ada Lovelace";
  const license = (await run(a)).get(`${STAGING}LICENSE`);
  assert.match(license, /Copyright \(c\) 2026 Ada Lovelace/);
});

test("merge style picks the matching merge command", async () => {
  assert.equal(defaults().advanced.mergeStyle, "merge", "merge commits are the default");
  assert.match((await run(defaults())).get(".claude/rules/git.md"), /gh pr merge <pr> --merge --delete-branch/);
  for (const style of ["squash", "merge", "rebase"]) {
    const a = defaults();
    a.advanced.mergeStyle = style;
    const git = (await run(a)).get(".claude/rules/git.md");
    assert.match(git, new RegExp(`gh pr merge <pr> --${style} --delete-branch`));
    for (const other of ["squash", "rebase"].filter((s) => s !== style)) {
      assert.doesNotMatch(git, new RegExp(`gh pr merge <pr> --${other}`), `${style} bind mentions --${other}`);
    }
    assert.match(git, /Release PRs .* always use `--merge`/, "gitflow releases stay merge commits");
  }
});

test("default-branch choice flips the workflow-change guidance", async () => {
  const a = defaults();
  const mainDefault = (await run(a)).get(".claude/rules/releases.md");
  assert.match(mainDefault, /lands on `main` first as a `hotfix\/<name>` PR/);
  a.advanced.devIsDefault = true;
  const devFiles = await run(a);
  assert.match(devFiles.get(".claude/rules/releases.md"), /workflow changes are ordinary work PRs into `develop`/);
  assert.doesNotMatch(devFiles.get(".claude/rules/git.md"), /always pass `--base develop`/);
});

test("the first-setup steps follow the branch model", async () => {
  // Each branch model's own sentence; a bind shows its own and none of the others.
  const models = [
    { name: "gitflow, main default", branching: "gitflow", devIsDefault: false,
      own: /Once it merges, cascade it into `develop`/ },
    { name: "gitflow, develop default", branching: "gitflow", devIsDefault: true,
      own: /so the PR targets it\. Once it merges, run `[^`]*setup-review-gate\.sh` to protect both branches/ },
    { name: "trunk", branching: "trunk", devIsDefault: false,
      own: /Once it merges, run `[^`]*--branch main` to protect `main`/ },
  ];
  for (const model of models) {
    const a = defaults();
    a.advanced.branching = model.branching;
    a.advanced.devIsDefault = model.devIsDefault;
    const text = (await run(a)).get(".claude/rules/review-workflow.md");
    const firstSetup = text.slice(text.indexOf("### The first setup PR"), text.indexOf("## If the gate"));
    assert.match(firstSetup, model.own, `${model.name}: its own steps`);
    for (const other of models.filter((m) => m !== model)) {
      assert.doesNotMatch(firstSetup, other.own, `${model.name}: no ${other.name} steps`);
    }
  }
});

test("rules carry no stale model names or polling loops", async () => {
  const files = await run(defaults({ team: true, client: true }));
  for (const [path, text] of files) {
    if (!path.startsWith(".claude/rules/") && !path.endsWith("CONTRIBUTING.md")) continue;
    assert.doesNotMatch(text, /\b(Sonnet|Opus)\b/, `${path} names a model`);
    assert.doesNotMatch(text, /sleep 420/, `${path} teaches a sleep loop`);
  }
});

test("every flag is read by a template or by bind.js", () => {
  const templates = coreFiles.map((f) => readFileSync(join(repo, "_core/project-template", f), "utf8")).join("\n");
  const bindSource = readFileSync(join(repo, "engine/bind.js"), "utf8");
  for (const name of Object.keys(flagsFor(defaults()))) {
    const used = templates.includes(`TOGGLE:${name} `) || templates.includes(`TOGGLE:${name}:off `) || bindSource.includes(`flags.${name}`);
    assert.ok(used, `flag "${name}" controls nothing`);
  }
});

test("always-on rules ship to every setup, the writing rule unless turned off", async () => {
  const a = defaults();
  let files = await run(a);
  for (const rule of ["task-tracking.md", "testing.md", "code-size.md", "security.md", "shipped-text.md"]) {
    assert.ok(files.has(`.claude/rules/${rule}`), `${rule} missing`);
  }
  assert.match(files.get("docs/security-posture.md"), /^# Security posture: \S/);
  a.advanced.plainWriting = false;
  files = await run(a);
  assert.ok(!files.has(".claude/rules/shipped-text.md"));
});

test("a project list of globs replaces the writing rule's paths, and only them", async () => {
  const rule = ".claude/rules/shipped-text.md";
  const a = defaults();
  const stock = (await run(a)).get(rule);
  assert.match(stock, /^---\npaths:\n {2}- "README\*"\n(?: {2}- .*\n)*---\n/, "the default list stays in the rule");
  const body = stock.slice(stock.indexOf("\n---\n") + 5);

  a.advanced.shippedTextPaths = ["**/*.gd", "addons/*/plugin.cfg", "**/*.{arb,po}", "docs/#public/**", "i18n/$&-$1.json"];
  const custom = (await run(a)).get(rule);
  assert.equal(custom, `---\npaths:\n  - "**/*.gd"\n  - "addons/*/plugin.cfg"\n  - "**/*.{arb,po}"\n  - "docs/#public/**"\n  - "i18n/$&-$1.json"\n---\n${body}`);

  const off = defaults();
  off.advanced.plainWriting = false;
  off.advanced.shippedTextPaths = ["src/**"];
  assert.ok(!(await run(off)).has(rule), "the list alone does not turn the rule on");

  for (const bad of [[], "docs/**", [42], [""], ['say "hi"'], ["a\\b"], ["a\nb"], [" docs/**"], ["x".repeat(201)]]) {
    const b = defaults();
    b.advanced.shippedTextPaths = bad;
    await assert.rejects(run(b), /shippedTextPaths/, JSON.stringify(bad));
  }
});

test("path-scoped rules keep their frontmatter at the top", async () => {
  const files = await run(defaults());
  for (const rule of ["testing.md", "code-size.md"]) {
    assert.match(files.get(`.claude/rules/${rule}`), /^---\npaths:\n/, `${rule} lost its paths frontmatter`);
  }
});

test("every code-research tool gets exactly one lookup sequence and no retired tools", async () => {
  for (const tool of Object.keys(CODE_RESEARCH_TOOLS)) {
    const files = await run(withTool(defaults(), tool));
    assert.equal(files.get(".claude/skills/find/SKILL.md").match(/^## Sequence$/gm).length, 1, `${tool}: /find sequence count`);
    for (const [path, text] of files) {
      assert.doesNotMatch(text, /ast-grep|sourcegraph|semgrep|ctags/i, `${tool}: ${path} mentions a retired tool`);
    }
  }
});

test("the adherence script ships only with a custom code-research tool", async () => {
  const script = ".claude/scripts/research-adherence.py";
  assert.ok(!(await run(defaults())).has(script));
  assert.ok(!(await run(withTool(defaults(), "findwright"))).has(script), "FindWright measures its own searches");
  for (const tool of ["custom"]) {
    const text = (await run(withTool(defaults(), tool))).get(script);
    const pattern = text.match(/TOOL = re\.compile\(r"(.*)"\)/)[1];
    assert.doesNotThrow(() => new RegExp(pattern), `${tool}: bad match pattern`);
    assert.notEqual(pattern, "(?!)", `${tool}: matches no tool call`);
  }
});

test("a custom code-research tool fills every value from its name and URL", async () => {
  const a = defaults();
  a.advanced.codeResearch = "custom";
  a.advanced.codeResearchCustom = { name: "Ast Grep.v2", url: "https://example.com/ag" };
  const values = valuesFor(a);
  assert.equal(values.TOOLS_CODE_RESEARCH_NAME, "Ast Grep.v2");
  assert.equal(values.TOOLS_CODE_RESEARCH_URL, "https://example.com/ag");
  assert.equal(values.TOOLS_CODE_RESEARCH_NAME_KEBAB, "ast-grep-v2");
  assert.equal(values.TOOLS_CODE_RESEARCH_NAME_UPPER_SNAKE, "AST_GREP_V2");
  assert.equal(values.TOOLS_CODE_RESEARCH_BYPASS_MARKER, "AST_GREP_V2_BYPASS:");
  const match = new RegExp(values.TOOLS_CODE_RESEARCH_MATCH);
  for (const name of ["mcp__ast-grep-v2__search", "mcp__ast_grep_v2__find", "mcp__plugin__astgrepv2_x"]) assert.match(name, match);
  for (const name of ["Grep", "ast_grep_v2", "mcp__findwright__search", "mcp__ast grep v2__x"]) assert.doesNotMatch(name, match);
});

test("a custom tool named after a built-in tool counts only MCP calls", () => {
  const a = defaults();
  a.advanced.codeResearch = "custom";
  a.advanced.codeResearchCustom = { name: "Grep", url: "https://example.com/grep" };
  const match = new RegExp(valuesFor(a).TOOLS_CODE_RESEARCH_MATCH);
  for (const name of ["Grep", "Glob", "Read", "Bash"]) assert.doesNotMatch(name, match);
  assert.match("mcp__grep__search", match);
});

// Bash rule matching as documented at code.claude.com/docs/en/permissions#wildcard-patterns:
// `*` matches any text including spaces, at any position; a trailing `:*` equals a trailing
// ` *`; and a trailing ` *` that is the rule's only wildcard also matches the bare command.
const toRegex = (rule) => {
  const p = rule.replace(/:\*$/, " *");
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  if (p.endsWith(" *") && p.indexOf("*") === p.length - 1) return new RegExp(`^${esc(p.slice(0, -2))}( .*)?$`);
  return new RegExp("^" + p.split("*").map(esc).join(".*") + "$");
};
// Deferred placeholders are filled by setup later; blank them to parse.
const settingsOf = (files, path) => JSON.parse(files.get(path).replace(/\{\{[A-Z0-9_]+\}\}/g, ""));
const bashRules = (list) => list.map((r) => r.match(/^Bash\((.*)\)$/)?.[1]).filter(Boolean).map(toRegex);
// The deny list lives in the committed settings, so every teammate and cloud session gets it.
const denyMatcher = (files) => {
  const rules = bashRules(settingsOf(files, `${STAGING}.claude/settings.json`).permissions.deny);
  return (cmd) => rules.some((r) => r.test(cmd));
};

test("the deny list blocks force pushes but allows --force-with-lease", async () => {
  const files = await run(defaults());
  const settings = settingsOf(files, ".claude/settings.local.json");
  assert.equal(settings.permissions.deny, undefined, "the local settings carry no deny list");
  // The matcher must reproduce the docs' own example table before it judges our rules.
  for (const [rule, yes, no] of [
    ["npm run *", ["npm run build", "npm run test --watch", "npm run"], ["npm install"]],
    ["git log * main", ["git log --oneline main", "git log -5 main"], ["git log main", "git push origin main"]],
    ["git * main", ["git merge main", "git push origin main"], ["git log"]],
    ["* --version", ["node --version"], ["node -v"]],
    ["ls *", ["ls -la", "ls"], ["lsof"]],
    ["ls:*", ["ls -la", "ls"], ["lsof"]],
    ["ls*", ["ls -la", "lsof"], []],
    ["* --help *", ["npm --help x"], ["npm --help"]],
  ]) {
    for (const cmd of yes) assert.ok(toRegex(rule).test(cmd), `matcher: ${rule} should match ${cmd}`);
    for (const cmd of no) assert.ok(!toRegex(rule).test(cmd), `matcher: ${rule} should not match ${cmd}`);
  }
  const denied = denyMatcher(files);
  for (const cmd of ["git push --force", "git push --force origin x", "git push origin x --force", "git push -f origin x",
    "git push origin -f", "git push -fu origin x", "git push origin x -fu", "git push -uf origin x", "git push origin -uf x",
    "git push origin +main", "git push --mirror origin", "git push origin --mirror",
    // `--upload-pack` runs a shell command, so the `git fetch`/`git pull` allows must not approve it.
    "git fetch --upload-pack=x .", "git fetch origin --upl=x", "git pull --upload-pack=x . main",
    // A mirror remote turns a later bare `git push`, which the allow list approves, into a mirror force push.
    "git remote add --mirror=push origin https://x/y", "git remote add --mi origin https://x/y",
    "git remote -v add --mirror=push origin https://x/y",
    // `gh repo sync --force` hard-resets a branch on GitHub.
    "gh repo sync --force", "gh repo sync owner/fork --branch main --force"]) {
    assert.ok(denied(cmd), `${cmd} should be denied`);
  }
  for (const cmd of ["git push --force-with-lease origin x", "git push origin x --force-with-lease", "git push origin feature/x",
    "git push -u origin feature/x", "git push --follow-tags origin x",
    "git remote add upstream https://x/y", "git remote -v", "git fetch origin", "git pull origin main"]) {
    assert.ok(!denied(cmd), `${cmd} should be allowed`);
  }
  // Short-flag bundles like `-qf` cannot be denied by text rules without also denying
  // `--force-with-lease`; only the global push guard catches them. Without it, they must
  // at least not be auto-approved, so the person sees the command before it runs.
  const allows = bashRules(settings.permissions.allow);
  for (const cmd of ["git push -qf origin main", "git push -vf origin main", "git push -uqf origin main",
    "git push origin main -qf", "git push -u origin x -qf"]) {
    assert.ok(!allows.some((r) => r.test(cmd)), `${cmd} must not be auto-approved`);
  }
  assert.ok(allows.some((r) => r.test("git push")), "a bare git push stays auto-approved");
});

// An allow rule skips the prompt and auto mode's check. The rules taken off the list, or cut down, must not
// come back in a form that throws away work, moves pushes, deletes on GitHub or runs any code.
test("the allow list leaves off the forms that lose work, delete on GitHub or run any code", async () => {
  const allows = bashRules(settingsOf(await run(defaults()), ".claude/settings.local.json").permissions.allow);
  const allowed = (cmd) => allows.some((r) => r.test(cmd));
  for (const cmd of ["git checkout -- .", "git checkout .", "git checkout HEAD -- src/a.js", "git restore .",
    "git checkout -b x -f", "git checkout -b x --force origin/main", "git rm -f src/a.js", "git stash drop",
    "gh issue comment 5 --delete-last --yes", "gh pr comment 5 --delete-last --yes", "git stash clear",
    "git restore --staged --worktree .", "git remote set-url origin https://x/y", "git remote remove origin",
    "gh issue delete 5", "gh issue transfer 5 other/repo", "gh api -X PUT repos/o/r/branches/main/protection",
    "node -e \"require('fs').rmSync('.', {recursive: true})\"", "python -c \"import shutil; shutil.rmtree('.')\""]) {
    assert.ok(!allowed(cmd), `${cmd} must not be auto-approved`);
  }
  for (const cmd of ["git stash", "git stash push -m wip", "git stash list", "git stash pop",
    "git remote -v", "git remote get-url origin", "gh issue view 5", "gh issue list --state open",
    "gh issue create --title x --body-file b.md", "gh issue edit 5 --body-file b.md"]) {
    assert.ok(allowed(cmd), `${cmd} should stay auto-approved`);
  }
});

test("the deny profiles protect the long-lived branches and grow with strict", async () => {
  const always = ["git push origin main", "git push -u origin main", "git push origin main --follow-tags",
    "git push origin HEAD:main", "git push origin feature/x:main", "git push origin HEAD:refs/heads/main",
    "git push origin refs/heads/main", "git push origin refs/heads/main --follow-tags", "git push origin --delete refs/heads/main",
    "git push origin :refs/heads/main", "git push origin main:main", "git push -d origin main", "git push --set-upstream origin main",
    "git push origin --delete main", "git push origin :main",
    "git rebase -i HEAD~3", "git rebase --interactive origin/develop", "git rebase origin/develop -i",
    "gh pr merge 12 --squash --admin", "gh pr merge --admin 12"];
  const develop = ["git push origin develop", "git push origin HEAD:develop", "git push origin develop --tags",
    "git push origin :develop", "git push origin HEAD:refs/heads/develop", "git push origin refs/heads/develop"];
  const strictOnly = ["git reset --hard", "git reset --hard origin/develop", "git reset -q --hard HEAD~1",
    "git clean -f", "git clean -fd", "git clean -df", "git clean -xdf", "git clean -d -f", "git clean --force",
    "git branch -D main", "gh repo delete owner/repo --yes", "gh api -X DELETE repos/o/r/git/refs/heads/x",
    "gh api repos/o/r/git/refs/heads/x --method DELETE", "gh api repos/o/r/git/refs/heads/x -X delete"];
  const never = ["git push origin feature/main", "git push origin main-fix", "git push origin feature/x",
    "git push origin refs/heads/main-fix", "git push origin HEAD:refs/heads/main-fix", "git push origin HEAD:mainline",
    "git push --force-with-lease origin feature/x", "git push origin v1.4.0", "git push -u origin chore/cascade-x",
    "git rebase origin/develop", "git rebase origin/develop --ignore-date", "git reset HEAD~1", "git reset --soft HEAD~1",
    "git clean -n", "git branch -D feature/x", "gh api repos/o/r/pulls", "gh pr merge 12 --squash", "gh pr merge 12 --merge"];
  for (const denyProfile of ["standard", "strict"]) {
    for (const branching of ["gitflow", "trunk"]) {
      const a = defaults();
      Object.assign(a.advanced, { denyProfile, branching });
      const label = `${denyProfile}/${branching}`;
      const denied = denyMatcher(await run(a));
      const gitflow = branching === "gitflow";
      for (const cmd of always) assert.ok(denied(cmd), `${label}: ${cmd} should be denied`);
      for (const cmd of develop) assert.equal(denied(cmd), gitflow, `${label}: ${cmd}`);
      for (const cmd of strictOnly) assert.equal(denied(cmd), denyProfile === "strict", `${label}: ${cmd}`);
      assert.equal(denied("git branch -D develop"), denyProfile === "strict" && gitflow, `${label}: git branch -D develop`);
      for (const cmd of never) assert.ok(!denied(cmd), `${label}: ${cmd} should be allowed`);
    }
  }
  const bad = defaults();
  bad.advanced.denyProfile = "paranoid";
  await assert.rejects(run(bad), /deny profile/);
});

// The interpreter's full path, found by a throwaway Node process. On Windows
// `python` is often an App Execution Alias, and once a process has started one,
// Node 20 aborts on its next start of an interpreter by full path
// (AssignProcessToJobObject: (87)). This process starts interpreters by full path only.
const python = spawnSync(process.execPath, ["-e", `
  const { spawnSync } = require("node:child_process");
  for (const cmd of ["python", "python3"]) {
    const r = spawnSync(cmd, ["-c", "import sys; assert sys.version_info >= (3, 8); print(sys.executable)"], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) { process.stdout.write(r.stdout.trim()); break; }
  }`], { encoding: "utf8" }).stdout || undefined;

test("the adherence script counts only code searches", { skip: !python && "needs Python 3.8+" }, async () => {
  const a = defaults();
  a.advanced.codeResearch = "custom";
  a.advanced.codeResearchCustom = { name: "Code Index", url: "https://example.com/code-index" };
  const text = (await run(a)).get(".claude/scripts/research-adherence.py");
  const marker = text.match(/BYPASS = "(.*)"/)[1];
  const cases = [
    ["mcp__code-index__find", { query: "x" }, "research"],
    ["Grep", { pattern: "foo", path: "src" }, "fallback"],
    ["Grep", { pattern: "foo", glob: "*.md" }, null],
    ["Grep", { pattern: "foo", type: "md" }, null],
    ["Glob", { pattern: "**/*.ts" }, "fallback"],
    ["Glob", { pattern: "docs/**/*.md" }, null],
    ["Bash", { command: "grep -rn foo src/" }, "fallback"],
    ["Bash", { command: "rg foo" }, "fallback"],
    ["Bash", { command: "git grep -n foo" }, "fallback"],
    ["Bash", { command: "cd src && rg foo" }, "fallback"],
    ["Bash", { command: "gh run view 1 --log | grep error" }, null],
    ["Bash", { command: "cat app.log | grep -r x" }, null],
    ["Bash", { command: "grep -rn TODO docs/*.md" }, null],
    ["Bash", { command: 'rg "foo|bar" docs/*.md' }, null],
    ["Bash", { command: 'grep -rn "a\\|b" src/ | head -5' }, "fallback"],
    ["Bash", { command: "grep foo file.ts" }, null],
    ["Bash", { command: "grep --regexp=foo file.ts" }, null],
    ["Bash", { command: `rg foo # ${marker} reason` }, "bypass"],
    ["PowerShell", { command: "Get-ChildItem -Recurse src | Select-String foo" }, "fallback"],
    ["PowerShell", { command: "Get-Content x.log | Select-String err" }, null],
    ["Read", { file_path: "src/a.ts" }, null],
  ];
  const dir = mkdtempSync(join(tmpdir(), "adherence-"));
  const script = join(dir, "research_adherence.py");
  writeFileSync(script, text);
  const transcript = join(dir, "session.jsonl");
  writeFileSync(transcript, cases.map(([name, input]) =>
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } })).join("\n"));

  const probe = spawnSync(python, ["-c", [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('m', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
    "print(json.dumps([m.classify(n, a) for n, a in json.loads(sys.argv[2])]))",
  ].join("\n"), script, JSON.stringify(cases.map(([n, i]) => [n, i]))], { encoding: "utf8" });
  assert.equal(probe.status, 0, probe.stderr);
  const got = JSON.parse(probe.stdout);
  cases.forEach(([name, input, want], i) => assert.equal(got[i], want, `${name} ${JSON.stringify(input)}`));

  const out = spawnSync(python, [script, transcript], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /1 calls, plain code searches: 8 \(plus 1 marked bypasses\) -> 11%/);
});

test("the push guard blocks force pushes in any flag bundle", { skip: !python && "needs Python 3.8+" }, async () => {
  // Hook location "repo" (the default) ships the guard in the project, registered in the
  // committed settings.json; "home" ships nothing and leaves the global install to engine/home.py.
  const lf = (p) => readFileSync(join(repo, p), "utf8").replace(/\r\n/g, "\n");
  assert.equal((await run(defaults())).get(".claude/hooks/push-guard.py"), lf("_core/global-template/hooks/push-guard.py"));
  const atHome = defaults();
  atHome.advanced.hookLocation = "home";
  const homeFiles = await run(atHome);
  assert.ok(![...homeFiles.keys()].some((p) => p.startsWith(".claude/hooks/")), "home location ships no project hooks");
  assert.equal(JSON.parse(homeFiles.get(`${STAGING}.claude/settings.json`)).hooks, undefined, "home location registers no project hooks");
  assert.equal(JSON.parse((await run(defaults())).get(".claude/settings.local.json").replace(/\{\{[A-Z0-9_]+\}\}/g, "")).hooks,
    undefined, "the local settings never register hooks");

  // A stack command the setup allows must never be `git push`: it would approve force pushes.
  assert.match(lf("plugin/skills/setup/SKILL.md"), /Never add a rule for `git push` or a bare `git`/);

  // Register it the way the plugin's setup does, with this machine's interpreter and a
  // temporary home. Exec form, so no shell is involved.
  const exe = python;
  const home = mkdtempSync(join(tmpdir(), "push-guard-")).split("\\").join("/");
  const installed = spawnSync(exe, [join(repo, "engine/home.py"), "--home", home, "install-hook",
    join(repo, "_core/global-template/hooks/push-guard.py"), "--python", exe, "--matcher", "Bash|PowerShell"],
  { encoding: "utf8" });
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  const settings = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
  const entry = settings.hooks.PreToolUse[0].hooks[0];
  // The bare name when PATH resolves it to this interpreter, else the absolute path.
  assert.ok([exe, "python3", "python"].includes(entry.command), entry.command);
  assert.ok(Array.isArray(entry.args), "exec form, so no shell expands the path");
  const runHook = (root, input) => spawnSync(entry.command, entry.args.map((s) => s.split(home).join(root)), { input, encoding: "utf8" });
  // "deny" is exit 2; "ask" is exit 0 with an ask decision on stdout; "allow" is a silent exit 0.
  const decide = (r) => r.status === 2 ? "deny"
    : r.status === 0 && /"permissionDecision": "ask"/.test(r.stdout) ? "ask"
    : r.status === 0 && r.stdout === "" ? "allow" : `exit ${r.status}: ${r.stdout}${r.stderr}`;
  const verdict = (tool, command) => decide(runHook(home, JSON.stringify({ tool_name: tool, tool_input: { command } })));
  // The table rows below are each their own hook process, so eight run at a time.
  const runHookLater = (input) => new Promise((resolve) => {
    const child = spawn(entry.command, entry.args);
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", (part) => { stdout += part; });
    child.stderr.setEncoding("utf8").on("data", (part) => { stderr += part; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });
  const verdicts = async (rows) => {
    const results = [];
    let next = 0;
    const worker = async () => {
      for (let i = next++; i < rows.length; i = next++) {
        const [tool, command] = rows[i];
        results[i] = decide(await runHookLater(JSON.stringify({ tool_name: tool, tool_input: { command } })));
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return results;
  };
  const missing = runHook(mkdtempSync(join(tmpdir(), "no-hook-")), JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } }));
  assert.notEqual(missing.status, 2, "a missing hook file must not block every call");
  // Certain force pushes in plain commands are blocked.
  const both = [
    "git push --force", "git push origin main --force", "git push -f origin x", "git push origin x -f",
    "git push -fu origin x", "git push -uf origin x", "git push -qf origin main", "git push -vf origin main",
    "git push origin main -qf", "git push -uqf origin main", "git push origin +main", "git push origin -- +main",
    "git -C repo push -f", "cd repo && git push --force origin x", "echo hi; git push -qf", "GIT_TRACE=1 git push -f",
    "/usr/bin/git push -f", "git push --force=true origin x", "git push -qf origin main # note", "git push --mirror origin", "git push --mirr origin",
    "git push --m origin", "git --config-env core.x=HOME push -f origin main", "git --attr-source HEAD push -qf origin main",
    "(git push -qf origin main)", "if x; then git push -qf origin main; fi",
    "for r in a; do git push -qf origin main; done", "GIT.EXE push -f origin main",
    // Wrappers with their own options cannot hide the push.
    "sudo -u me git push -qf origin main", "timeout 5 git push -f origin main", "nice -n 5 git push -qf origin main",
    "command -p git push -qf origin main", "env -i git push -qf origin main", "time -p git push -qf origin main",
  ];
  const bashOnly = [
    "git commit -m \"fix \\\"x\" && git push -qf origin main", "a & git push -qf origin main",
    // Line continuations are joined first, and quotes or escapes inside `push` are read as the shell reads them.
    "git push origin main \\\n-qf", "cd repo && \\\ngit push -qf origin main",
    "git pu''sh -qf origin main", "git \"pu\"sh -qf origin main", "git pu\\sh -qf origin main",
    // A redirect glued to the program name, and git's own dashed push program.
    "git>/dev/null push -qf origin main", "git</dev/null push -qf origin main", "git&>/dev/null push -qf origin main",
    "/usr/lib/git-core/git-push -qf origin main",
    "case x in a) git push -qf origin main;; esac", "if git push -qf origin main; then echo ok; fi",
    "while git push -qf origin main; do break; done",
    // Bash on Linux reads backslash + CR as an escaped CR, so the LF still ends the
    // command; Git Bash drops the CR and joins the lines. Both readings are checked.
    "echo x \\\r\ngit push -qf origin main", "git commit -m wip \\\r\ngit push -qf origin main",
    "git push origin main \\\r\n  --force", "git push \\\r\n  -f origin main",
    "# C:\\work\\repo\\\r\ngit push origin main \\\r\n  --force",
    // Read whole, a force word glued to a separator is still a word.
    "cd /c/work/repo  # C:\\work\\repo\\\ngit push origin main \\\n  -f; git log --oneline -1",
    "# deploy notes\\\ngit push origin main \\\n  -qf|tail -1",
    "# output lands in C:\\work\\repo\\\r\ngit push origin main \\\r\n  --force; echo done",
    // A backtick ending a line closes a substitution; it is no line continuation in Bash.
    "VERSION=`cat VERSION`\ngit push -f origin main", "REV=`git rev-parse HEAD`\r\ngit push -f origin main",
    // Bash does not continue a comment, so a `\` ending one leaves the next line its own command.
    "echo start # logs land in C:\\temp\\\ngit push -f origin main", "# Build output lands in dist\\\ngit push origin main --force",
    // A comment's `\` ends its line while a later continuation still joins.
    "# Build output lands in C:\\out\\\ngit push \\\n  --force origin main", "echo x  # C:\\x\\\ngit push origin \\\n  +main",
    "# C:\\x\\\ngit \\\n  push -f origin main", "cd /c/work/repo  # C:\\work\\repo\\\ngit push origin main \\\n  -f",
    "git push \\\n#x\ngit push -f origin main",
    // A `#` after `)` begins a word, so it starts a comment too.
    "(cd build && make)# output lands in C:\\out\\\ngit push -f origin main", "((n++))# C:\\x\\\ngit push -f origin main",
    "case $B in main)# C:\\x\\\ngit push -f origin main;; esac",
    // A backtick pair closes on its own line, so a stray backtick in a comment
    // or heredoc body does not swallow the push's substitution.
    "# strip the ` from names\ngit push origin `git branch --show-current` --force",
    "cat > notes.md <<'EOT'\nWrap commands in ``` fences.\nEOT\ngit push origin `git branch --show-current` --force",
    // After a heredoc body pairs quotes wrongly, the plain reading still joins the push.
    "cat <<'EOF'\ndon't\nEOF\n# C:\\x\\\ngit push \\\n -f origin main",
    "echo \"a \\\nb\" ; git push \\\n -f origin main",
    // A `)` closing a substitution ends no word, and no comment starts inside `${...}`.
    "git push origin feature-$(date +%s)#1 \\\n -f", "git push origin $(echo main)#x \\\n  --force",
    "git push origin ${B%% #*} \\\n  --force", "git push origin <(true)#x \\\n  --force",
    // A quote in a heredoc body shifts no later line.
    "git commit -F - <<'EOF'\nDon't retry the upload\nEOF\necho \"built\" # it's in C:\\temp\\\ngit push -f origin main",
    "git commit -F - <<'EOF'\nFix the header on 13\" screens\nEOF\nnpm run build \\\n  # output in C:\\temp\\\ngit push -f origin main",
    "git commit -F - <<'EOF'\nDon't retry the upload\nEOF\ncd \"$REPO\" # it's in C:\\work\\\ngit push origin main \\\n  --force",
    // A comment inside backticks ends at the closing backtick; a `"$(...)"` is read as a command.
    "B=`git branch --show-current # current`; git push origin \"$B\" \\\n  --force", "git push origin `echo main #x` \\\n  --force",
    "git tag -a v1.2 -m \"$(printf \"Release #%s\" 12)\" && git push origin main \\\n  --force",
    "git commit -m \"$(echo \"it's done\")\" && git push origin main \\\n  -f",
    "git commit -m \"$(cat <<'EOF'\nfix: the 13\" screens, don't\nEOF\n)\"\ngit push origin main \\\n  --force",
    // Input is UTF-8 on every platform; a Windows code-page decode would fail on the curly quote.
    "git commit -m \"fix “x”\" && git push -qf origin main",
  ];
  const powershellOnly = ["& \"C:\\Program Files\\Git\\cmd\\git.exe\" push -qf origin main", "git -C \"C:\\repo\\\" push -f",
    "git push origin main `\n-qf", "git push origin main `\r-qf", "git push origin main `\r\n-qf",
    ". git push -qf origin main",
    // The first word of a block is a command.
    "try { iex 'git push -qf origin main' } catch {}", "if ($a) { x } else { iex 'git push -qf origin main' }",
    "$x | ForEach-Object { iex 'git push -qf origin main' }", "if ($a) {iex 'git push -qf origin main'}",
    // A statement complete before a here-string still runs.
    "git push -qf origin main; Write-Output @\"\nx\n\"@",
    // A script block bound to a pipeline parameter runs once per piped object.
    "Get-Item x | Select-String -LiteralPath { git push -qf origin main } -Pattern a",
    // An unquoted comma passes array elements as separate arguments, and a
    // backtick inside double quotes before a plain character is dropped.
    "git push origin main,-qf", "git push origin main,+main", "git push origin main ,-qf",
    "git push origin main \"`-qf\"", "git push origin main \"`--force\"", "git push origin \"`+main\"",
    // The call operator glued to git, around a parenthesized name, or a command lookup.
    "&git push -qf origin main", "&'git' push -qf origin main", "& (\"git\") push -qf origin main",
    "&git.exe push -qf origin main", "&(Get-Command git) push -qf origin main",
    "& (gcm git) push -qf origin main", "git>out.txt push -qf origin main",
    // PowerShell runs a parenthesized argument as a command, so these push for certain.
    "Write-Output (git push -qf origin main)", "echo (git push -qf origin main)",
    "git commit -m (git push -qf origin main)",
    // In PowerShell 7 a mid-line `&` starts a background job and ends the statement; so does a lone CR.
    "git commit -m wip & git push -qf origin main", "echo x & git push -qf origin main",
    "Write-Output x & git push -qf origin main", "git commit -m wip\rgit push -qf origin main",
    // The comment after a backtick continuation hides its quote, so the push is read.
    "Write-Output x`\n# \"\ngit push -qf origin main",
    // A `` `u{...} `` escape decodes inside double quotes.
    "git push origin main \"-`u{66}\""];
  // Silent passes: pushes on the allow-list, commands that never push, and text that only mentions one.
  const allowed = [
    "git push", "git push -u origin feature/fix-bug", "git push --force-with-lease origin x",
    // A `)` in quoted text, a top-level `case` pattern and a heredoc list item keep statements apart.
    "git push origin main && echo \"done :)\" && tail -f log.txt",
    "case \"$b\" in main) git push origin main;; *) rm -f tmp.txt;; esac",
    "git push -u origin feat && gh pr create --base develop --body \"$(cat <<'EOF'\n1) adds +2 tests\nEOF\n)\"",
    // An arithmetic `+`, and mirror values git reads as false.
    "git push origin v$((n + 1))", "git push origin v$(( (n + 1) ))", "git -c remote.origin.mirror=false push origin",
    "git -c remote.origin.mirror=0 push origin",
    // A substitution inside a case arm reads like any other.
    "case \"$1\" in tag) git push origin \"v$(date +%Y.%m.%d)\";; esac",
    "case \"$1\" in go) git push origin \"$(git rev-parse --abbrev-ref HEAD | cut -d/ -f2)\";; esac",
    "printf $'\\e[1mdone\\e[0m\\n'; git push origin main",
    // A `$'` ending a single-quoted pattern starts no ANSI-C string.
    "git branch --merged | grep -v 'main$' | xargs -r git branch -d; git push origin main; rm -rf dist; echo 'cleaned up'",
    "grep -c '^$' CHANGELOG.md; git push -u origin feature/x && rm -rf .cache && echo 'ok'",
    "git tag | grep -E '^v[0-9]+$'\ngit push origin main\nrm -rf build\necho 'done'",
    // A `$'` string ends on its own line, so an apostrophe before it pairs no lines together.
    "git commit -m \"$(cat <<'EOF'\nfix: don't treat 'v1.0$' tags as releases\n\nDetails.\nEOF\n)\" && git push origin feature/x && rm -rf build && echo 'done'",
    "# Keep only lines that don't match '^$'\ngrep -v '^$' in.txt > out.txt\ngit push origin main\nrm -rf tmp\necho 'ok'",
    // A Bash command with a `\` ending a line and no force word after its push.
    "git push origin main \\\n#--force", "echo 'a\\\n' ; git push origin main",
    "git push -u origin feature/x \\\n  && echo pushed", "git commit -m \"fix: handle the lock \\\nit's stale now\" && git push origin main",
    "git commit -m \"$(cat <<'EOT'\nfix: don't split names on a stray ` char\nEOT\n)\" && git push origin feature/x && rm -rf build && echo \"built at `date`\"",
    // Bash has no `` `u{...} `` escape.
    "git push origin main \"-`u{66}\"",
    // A quote that opens or closes a word is its edge, so a quoted variable
    // before a suffix is a branch name, not a flag.
    "git push -u origin \"${TICKET}-fix\"", "git push -u origin \"${TICKET}\"-fix",
    "git push -u origin \"$(whoami)-hotfix\"", "git push origin \"${TAG}+build\"",
    // The word "case" in a message, an apostrophe in a heredoc body or a comment.
    "git commit -m \"$(cat <<'EOF'\nfix: handle the upper case branch names\nEOF\n)\" && git push origin HEAD && rm -rf .cache",
    "cat <<'EOF' > x.md\ndon't\nEOF\ngit push origin x\nrm -f tmp", "# it's done\ngit push origin x && rm -rf .cache",
    "git commit -m \"just in case\" && git push origin $(git branch --show-current) && rm -rf x",
    // Everyday chains: commit then push, trim the output, delete one branch and push another.
    "git add -A && git commit -q -m \"fix(x): y\" && git push -q origin feature/x 2>&1 | tail -1; git log --oneline -1",
    "git push origin --delete hotfix/x 2>&1 | tail -1; git checkout -q -b chore/c origin/develop; git push -q -u origin chore/c 2>&1 | tail -1",
    // Redirected output, and a mirror setting that is off.
    "git push origin main > /tmp/log 2>&1", "git push -u origin feature/x 2> err.txt",
    "git -c remote.origin.mirror=false push origin", "git -c remote.origin.mirror=0 push origin",
    // Flags of a command inside a substitution belong to that command, not the push.
    "git push origin $(git rev-parse --abbrev-ref HEAD | cut -d/ -f2)", "git push -u origin \"$(git branch --show-current)\"",
    "git push origin `git config -f x.cfg branch.name`",
    "git commit -m \"$(cat <<'EOF'\nfix: handle the edge case\nEOF\n)\" && git push origin feature/x",
    "echo showcase; git push origin x",
    // A delete on one remote and a push to another; a substitution in a commit message.
    "git push upstream --delete x && git push origin x", "git commit -m \"$(date): push\" && git push origin x",
    "git push origin x --force-with-lease=x:abc", "git push --force-if-includes --force-with-lease origin x",
    "git push --follow-tags origin x", "git push --tags",
    // Trimming a push's output with a filter that only reads and prints.
    "git push origin feature/x 2>&1 | tail -1", "git push origin x 2>&1 | grep -v remote | head -3",
    "cd /c/repo; git push -q -u origin feature/a 2>&1 | tail -2; git push -q -u origin feature/b 2>&1 | tail -2; echo pushed",
    "cd /c/repo; git push origin feature/a 2>&1 | tail -2; git rev-parse --short HEAD",
    "git push origin HEAD:refs/heads/x", "cd repo && git push -u origin feature/x", "git push origin x 2>&1",
    "git log -f", "git commit -m \"push -f later\"",
    "cat <<-EOF > notes.md\n\tnotes\n\tEOF", "(( n = 1 << 2 ))\necho done", "git remote add origin https://example.com/a.git",
    // Pushes that are not git's, and a push next to segments known to leave git alone.
    "git stash push -m wip", "gh run list --event push", "docker push img:1",
    "git add . && git commit -m \"x\" && git push origin x", "git fetch origin && git push -u origin x",
    "printf 'fix push retries' | git commit -F -",
    "gh pr create --title \"fix push retries\" --body \"Pushes now retry.\"", "cat hooks/push-guard.py", "git add _core/global-template/hooks/push-guard.py", "git log --grep=push",
  ];
  // Force pushes hidden in forms the guard can still read for certain.
  const hidden = [
    "eval \"git push -qf origin main\"", "echo $(git push -qf origin main)", "out=$(git push -qf origin main 2>&1)",
    "x=`git push -qf origin main`", "diff <(git push -qf origin main) x", "{ git push -qf origin main; }",
    // `$'...'` and `$"..."` inside the subcommand name, decoded as Bash does.
    "git pu$'sh' -qf origin main", "git pu$\"sh\" -qf origin main", "git $'\\x70ush' -qf origin main",
    "git $'\\160ush' -qf origin main", "git send$'-'pack --force https://x/y main",
    // A `case` pattern named like a print or search command is still a pattern.
    "case grep in\ngrep ) git push -qf origin main;;\nesac", "case x in x) :;; echo ) git push -qf origin main;; esac",
    // A shell string or `eval` in command position, also after a wrapper or keyword.
    "sudo -E bash -c 'git push -qf origin main'", "env -i A=1 sh -c 'git push -qf origin main'",
    "timeout -s KILL 5 sh -c 'git push -qf origin main'", "xargs -0 sh -c 'git push -qf origin main'",
    "if sh -c 'git push -qf origin main'; then :; fi", "case x in x) eval 'git push -qf origin main';; esac",
    "f() { eval 'git push -qf origin main'; }; f", "f() ( sh -c 'git push -qf origin main' )",
    "coproc eval 'git push -qf origin main'", "sudo -iu me sh -c 'git push -qf origin main'",
    // Statements complete before an unreadable point still run.
    "git push -qf origin main\ncat <<EOF", "git push -qf origin main; echo \"x", "git push -qf origin main; x=$(echo",
    // A `<name>` in a message is no redirect; a digit in a short bundle; a path ending in a
    // subcommand name; a quoted separator in an option value.
    "git commit -m \"docs: explain <name>\" && git push -f origin main && echo \"done\"",
    "git push -4f origin main", "git push -6qf origin main",
    "git -C ../notes push -f origin main", "git -C /work/clone push -f origin main",
    "git -C \"C:/Work/R&D/repo\" push -f origin main",
    // An option value with a space, or a substitution, between `git` and `push`.
    "git -C \"/c/My Repo\" push -f origin main", "git --git-dir \"/c/My Repo/.git\" push -f",
    "git -c \"user.name=A B\" push -f origin main", "git -c core.sshCommand=\"ssh -i ~/.ssh/k\" push --force origin main",
    "git -C \"$(pwd)/My Repo\" push -f", "git $(true) push -f", "bash -c 'git \"$@\"' _ push -qf origin main",
    // Text the guard cannot fully place is still read: an unclosed heredoc or
    // quote, deep nesting, a comment, text piped into a shell.
    "cat <<EOF\ngit push -qf origin main", "echo \"x; git push -qf origin main", "x=$(echo; git push -qf origin main",
    "echo " + "$(echo ".repeat(9) + "git push -qf origin main" + ")".repeat(9),
    "git push -- +main", "git push origin {-qf,x}", "echo hi # && git push -qf origin main",
    "cat <<EOF\nnever closed\ngit push -qf origin main", "echo git push -qf origin main | sh",
    "echo '; git push -qf origin main' | git commit --allow-empty -F - | sh",
    // A redirect glued to `push` ends the word, as in the shell.
    "git push>/dev/null -qf origin main", "git push<in -qf origin main", "git push&>/dev/null -qf origin main",
    // A redirect glued to a flag ends the word there, so the flag still reaches git.
    "git push origin main -qf>/dev/null", "git push origin main --force>/dev/null", "git push origin main -f&>/dev/null",
    "git push origin main -qf> /dev/null", "git push origin main --mirror>log",
    // Bash's clobber redirect `>|` is no pipe.
    "git push >| /dev/null -qf origin main", "git push origin main -qf 2>| err",
    // Bash on Linux reads a carriage return as part of a word, so `\r#` starts no
    // comment and `\r` is a word; the guard blocks on that reading too.
    "git push origin main >out\r# -qf", "git push -o\r -qf origin main",
    // A separator inside a substitution does not end the statement around it.
    "git push $(true;) -qf origin main", "git push `:;` -qf origin main", "git push origin main ${X//;/} -qf",
    "git push origin main ${X:-|} -qf", "git push $(\n) -qf origin main", "echo \"$(git push -qf origin main)\"",
    // Bash's `$'...'` and `$"..."` quoting, with escapes decoded.
    "git push origin main $'-qf'", "git push origin $'+main'", "git push origin main $\"-qf\"",
    "git push origin main $'\\x2dqf'", "git push origin main $'\\055qf'",
    // A heredoc body is text; the statements after it are read.
    "cat > notes.md <<'EOF'\nnotes\nEOF\ngit push -qf origin main", "cat <<EOF\n$(git push -qf origin main)\nEOF",
    "git commit -q -F - <<'EOF'\nmsg\nEOF\ngit push -qf origin main", "cat <<-EOF\n\tnotes\n\tEOF\ngit push -qf origin main",
    "git commit -m \"$(cat <<'EOF'\nfix: push retries\nEOF\n)\" && git push -qf origin main",
    "wc -c <<< hello\ngit push -qf origin main",
    // An arithmetic shift is no heredoc, and a heredoc apostrophe does not hide a later `$'...'`.
    "(( n = 1 << 2 ))\ngit push -qf origin main", "echo $((x << y))\ngit push -qf origin main",
    "cat <<'EOF'\ndon't\nEOF\ngit push origin main $'-qf'",
    // An apostrophe in a heredoc body or a comment does not stop line continuations.
    "cat > CHANGELOG.md <<'EOF'\nIt's fixed.\nEOF\ngit -C repo \\\n  push --force origin main",
    "cat > x.md <<'EOF'\nIt's fixed.\nEOF\ngit push origin main \\\n-qf",
    "# don't push yet\ncd repo && \\\ngit push -qf origin main",
    // `#` right after `(` starts a comment.
    "(#'\ngit push -qf origin main #'\n)",
    // Inside `$'...'` a backslash escapes the quote.
    "echo $'it\\'s done'\ngit push -qf origin main", "git commit -m $'don\\'t' && git push -qf origin main",
    // A `case` pattern's `)` does not close the substitution; the word "case" in text changes nothing.
    "git push $(case x in x) echo;; esac) -qf origin main",
    "x=$(case $y in a) echo a;; b) echo b;; esac); git push -qf origin main",
    "x=$(" + "echo a; ".repeat(10) + "case $y in a) echo a;; esac); git push -qf origin main",
    "x=$(grep -in case f); git push -qf origin main",
    "x=$(echo just in case); git push -qf origin main", "x=$(echo do case); git push -qf origin main",
    // A line continuation joins before words are split: `x=1\<LF>#` is the word `x=1#`.
    "x=1\\\n#; git push -qf origin main", "x=1\\\n\\\n#; git push -qf origin main",
    // A `case` after `{`, `!` or another reserved word is counted too.
    "x=\"$({ case a in a) echo \"it's\";; esac; })\"; git push -qf origin main",
    "x=$(if case a in a) true;; esac; then echo \"it's\"; fi); git push -qf origin main",
    "git commit -m \"$(cat <<'EOF'\nfix: handle the edge case where the lock is stale\nEOF\n)\" && git push -f origin main",
    // In an unquoted heredoc body, quotes and `#` are text and `$(...)` still runs.
    "cat <<EOF\ndon't\n$(git push -qf origin main)\nEOF", "cat <<EOF\n# $(git push -qf origin main)\nEOF",
    // An escaped space before `#`, a `#` inside `${...}` and a quoted `>` start no comment or redirect.
    "A=\\ # git push -qf origin main", "X=main; git push origin ${X:-;#} -qf", "git push --repo=\">\" -qf origin main",
    // Forcing settings and one-off aliases on the push itself.
    "git -c remote.origin.push=+main:main push origin", "git -c remote.origin.mirror=true push origin",
    "git -c alias.p='push -f' p origin main", "git -c alias.p=push p -f origin main",
    "git -c alias.p='!git push -f' p origin main",
    // Config keys ignore case, and an alias can name another alias.
    "git -c alias.P='push -f' p origin main", "git -c alias.q='push -f' -c alias.p=q p origin main",
    "git -c alias.p='push -f' P origin main", "git -c alias.b='push -f' -c alias.a=b a origin main",
    "git -c \"alias.p=push origin '+main'\" p", "git -c alias.p='!sh -c \"git push -qf origin main\"' p",
    "git -c remote.origin.mirror push origin", "git -c remote.origin.mirror=Yes push origin",
    // git's push plumbing has its own --force.
    "git send-pack --force https://x/y main", "git http-push --force https://x/y main",
    // Literal command strings run by another shell, read after its quotes and escapes are removed.
    "sh -c 'git pu\"\"sh -qf origin main'", "sh -c 'git pu\\sh -qf origin main'", "sh -c 'g\\it push -qf origin main'",
    "bundle exec sh -c 'git pu\"\"sh -qf origin main'", "sh -c 'git\tpush -qf origin main'",
    "uv run sh -c 'git pu\"\"sh -qf origin main'", "sh -c \"git pu''sh -qf origin main\"",
    "bash -lc 'git push -qf origin main'", "pwsh -Command 'git push -qf origin main'",
    // Shell options before `-c`, `c` inside a bundle, and `--` before the string.
    "bash -l -c 'git push -qf origin main'", "sh -e -c 'git push -qf origin main'",
    "bash --login -c 'git push -qf origin main'", "bash -cx 'git push -qf origin main'",
    "bash -c -- 'git push -qf origin main'", "bash -euo pipefail -c 'git push -qf origin main'",
    // A `+` glued to a substitution, a mirror value git reads as true, a here-string.
    "git push origin \"+${BRANCH}\"", "git push origin +$(git branch --show-current)",
    "git push origin +`git branch --show-current`",
    "git -c remote.origin.mirror=2 push origin", "git -c remote.origin.mirror=-1 push origin",
    "git -c remote.origin.mirror=1k push origin",
    "bash <<< \"git push -qf origin main\"", "sh <<< '/usr/bin/git push -qf origin main'",
    // A substitution inside a force word, escaped or decoded separators, a `!` alias
    // running the dashed program, a quoted mirror value, a `+` ref after a quoted `>`.
    "git push -q$(true)f origin main", "git push --for$(:)ce origin main", "git push -`true`f origin main",
    "git push origin +\"\"\"$(git branch --show-current)\"",
    "git -c a.b=\\; push -f origin main", "git -c a.b=$';' push -f origin main", "git -c a.b=$'\\n' push -f origin main",
    "git -c c.d=\\\" -c a.b=\"x;y\" push -f origin main", "git push origin main $'-\\u66'",
    "echo case; git -c a.b=$(:;) push -f origin main; echo esac",
    "case $b in main) git push origin $(git branch --show-current | tr a b) --force;; esac",
    "git -c alias.p='!git-push -f' p origin main", "git -c alias.p='!/usr/lib/git-core/git-push' p -f origin main",
    "git -c \"remote.origin.mirror= 1\" push origin", "git push origin -o \"x>\" +main",
    // A quoted substitution as a git option's value, and `case` as an argument.
    "git -C \"${REPO}\" push --force origin main", "git -C \"$(git rev-parse --show-toplevel)\" push -f origin main",
    "git -C \"`pwd`\" push -f origin main", "git --git-dir \"${GIT_DIR}\" push -f origin main",
    "git push $(git config --get x --ignore-case | head -1) -f origin main",
    // A variable standing for git, bare or with a default.
    "$GIT push -f origin main", "${GIT:-git} push -f origin main",
  ];
  // Text that only mentions a force push is blocked too: the guard reads text, not
  // shell grammar. The block message says to pass such text in a file.
  const mentions = [
    "rg -t sh -c 'git push -f'", "grep -rn -e eval -e 'git push -f' scripts/",
    "git grep -n -e eval -e 'git push -f'", "git log -S eval -S 'git push --force'",
    "python - <<'EOF'\nrows = ['git push -qf origin main']\nEOF",
    "cat > notes.md <<'EOF'\n## Force pushes\ngit push -f origin main\nEOF",
    // A quoted string spanning lines: its closing quote pairs with the next one on
    // its last line, so a later statement's flag reads as the push's.
    "git commit -m \"Fix the lock\n\nDetails here\" && git push origin main && rm -rf .cache && echo \"ok\"",
    // A Bash command with a `\` ending a line is read whole, so a force word
    // anywhere after its push blocks, even one of another command.
    "git push origin main \\\n  && rm -rf build", "echo a#b\\\ngit push -f origin main",
    "git commit -m \"fix #12: handle the lock \\\nit's stale now\" && git push origin main && rm -rf .cache && echo 'ok'",
    "# don't let git touch C:\\temp\\\ngit push origin main && rm -rf build && echo 'done'",
    "git push origin \"$BRANCH\"  # mirrors C:\\work\\repo\\\nrm -rf build",
    "git commit -m \"$(cat <<'EOF'\nfix: handle the lock\nEOF\n)\"\ngit push origin main  # mirrors C:\\work\\repo\\\nrm -rf build",
    "git commit -m \"$(cat <<'EOF'\nfix: push retries\n\ngit push -f was wrong\nEOF\n)\" && git push origin feature/x",
    "echo \"git push -f\"", "echo git push -f", "git commit -m \"Never run \\\"cd repo && git push -f\\\" here\"",
    "echo a \\\n# git push -f\ngit push origin x", "git push origin x # never -f here",
    "git commit -m \"unbalanced && git push -f",
  ];
  // The guard never asks: what it cannot see in the text runs as it would without it.
  // Project deny rules cover some of these by text.
  const unguarded = [
    "git push origin --delete old-branch", "git push -d origin old-branch",
    "git push origin --delete main && git push -u origin HEAD",
    // A branch deleted and then pushed again.
    "git push origin --delete main && git push origin main", "git push origin :main; git push origin main",
    "git push origin x 2>&1 | tail -1 | sh", "git push origin x | tee .git/config",
    "git push -o ci.skip origin x", "git push origin main:+notes",
    "git push --repo=origin", "git push $FLAGS origin main",
    "git remote add --mirror=push b https://example.com/b.git", "git config remote.b.mirror true",
    "git config alias.p 'push -f'", "git config --global alias.p 'push -f'",
    "hash -p /usr/bin/git g; g push -qf origin main", "alias g=git\ng push -qf origin main",
    "sh -c '/usr/bin/gi[t] push -qf origin main'",
    "gh alias set --shell p 'git \"$@\"'; gh p push -qf origin main", "gh extension exec pusher push -qf origin main",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.push GIT_CONFIG_VALUE_0=+main:main git push origin",
    "echo -qf | xargs git push origin main",
    "git --config-env=remote.origin.mirror=HOME push origin", "export HOME=/tmp/e; git push origin",
    "git fetch --upload-pack='git pu\"\"sh -qf origin main; git-upload-pack' .",
    "G=git; $G push -qf origin main",
    // One probe per remaining out-of-reach item: a flag built at run time, another
    // program, a spaced option value with a subcommand name in it, quotes paired
    // differently from the shell.
    "git push $(echo -qf) origin main", "git push -{q,f} origin main", "make force-push",
    "git -C \"My notes dir\" push -f origin main", "echo '$('; git push origin main ')' -f",
  ];
  const row = (tool, want, label) => (cmd) => [tool, cmd, want, label];
  const rows = [
    ...both.flatMap((cmd) => [row("Bash", "deny", "Bash should block")(cmd),
      row("PowerShell", "deny", "PowerShell should block")(cmd)]),
    ...bashOnly.map(row("Bash", "deny", "Bash should block")),
    ...powershellOnly.map(row("PowerShell", "deny", "PowerShell should block")),
    ...allowed.map(row("Bash", "allow", "should allow")),
    ...hidden.map(row("Bash", "deny", "Bash should block")),
    ...mentions.map(row("Bash", "deny", "text mentions block")),
    ...unguarded.map(row("Bash", "allow", "passes by design")),
    ...["git push origin feature/x 2>&1 | Select-Object -Last 1", "git push origin x 2>&1 | tail -1",
    // A carriage return ends a PowerShell line, so the `#` after it starts a comment.
    "git push origin main\r# -qf",
    // A parenthesized argument is one value; its words are not the push's.
    "git push origin (\"release/{0}\" -f $version)", "git push origin $(git branch --show-current)",
    "git push -u origin feature/x 2>&1 | Select-String -NotMatch remote",
    // A brace ends a statement, and a capitalized parameter is not a git flag.
    "if ($LASTEXITCODE -eq 0) { git push -u origin feature } else { Write-Host 'push skipped' -f Yellow }",
    "git push -u origin (Split-Path -Leaf (Get-Location))", "git push -u origin \"$($ticket)-fix\"",
    "git push -u origin (\"${TICKET}-fix\")", "git push -u origin @(\"$($t)-feature\")",
    "git push -u origin (\"$(git branch --show-current)-fix\")"].map(row("PowerShell", "allow", "PowerShell should allow")),
    // PowerShell text the guard reads although PowerShell would parse it differently:
    // a here-string, curly quotes, a Unicode space, text piped into `iex`.
    ...["$s = @'\ngit push -qf origin main\n'@",
    "git push origin main \u201c-qf\u201d", "git push origin \"x\u201c -qf \u201cy\"", "git push origin main\u00a0-qf",
    "echo 'git push -qf origin main' | iex", "Write-Output '; git push -qf origin main' | git commit --allow-empty -F - | iex",
    "echo 'git push -qf origin main'\n| iex", "Write-Output 'git push -qf origin main'\r\n| iex",
    "echo 'git push -qf origin main'\r  | iex", "Write-Output a`\n#; git push -qf origin main",
    // Quoted literals in a group are the command's arguments; a `+` glued to a substitution.
    "Start-Process git -ArgumentList @('push', '--force', 'origin', 'main') -NoNewWindow -Wait",
    "& git @('push','-qf','origin','main')", "git push ('-qf') origin main",
    "git push origin \"+$($b)\"", "git push origin \"+${b}\"", "& { git push -f origin main }",
    // A brace inside quotes, and an escaped separator.
    "git push origin 'main@{1}:main' --force", "git push origin \"@{u}\" -f", "git -c a.b=`; push -f origin main",
    "git -C \"$(Get-Location)\" push -f origin main", "git -C \"${env:REPO}\" push -f origin main",
    // A `\` ending a PowerShell path is no continuation; a backtick continuation is a space.
    "Set-Location C:\\work\\repo\\\ngit push -f origin main", "git push`\n-f origin main", "git push`\r\n-f origin main"]
      .map(row("PowerShell", "deny", "PowerShell should block")),
    // PowerShell forms whose force flag is not in the text.
    ...["git push @args", "git push $flags origin main",
    // PowerShell evaluates a parenthesized argument; Set-Item changes the environment next to a push.
    "git push origin main ('-q'+'f')", "git push origin (\"+{0}\" -f $b)", "Set-Item Env:HOME C:/e; git push origin",
    // After `--%` PowerShell passes separators through as words.
    "git push origin main -o --% ; -qf",
    // A program name built at run time, and a PowerShell alias for git.
    "&('gi'+'t') push -qf origin main",
    "sal -Value git g; g push -qf origin main", "Set-Alias -Value git -Name g; g push -qf origin main"]
      .map(row("PowerShell", "allow", "PowerShell passes by design")),
  ];
  const got = await verdicts(rows);
  rows.forEach(([, cmd, want, label], i) => assert.equal(got[i], want, `${label}: ${cmd}`));
  // Hooks run in the project directory; a repo's own json.py must not replace the hook's imports.
  const shadowed = mkdtempSync(join(tmpdir(), "push-guard-cwd-"));
  writeFileSync(join(shadowed, "json.py"), "raise SystemExit(1)\n");
  const inShadow = spawnSync(entry.command, entry.args, { cwd: shadowed, encoding: "utf8",
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push -qf origin main" } }) });
  assert.equal(decide(inShadow), "deny", "a project json.py must not disable the guard");
  assert.equal(verdict("Read", "git push -f"), "allow", "other tools pass");
  // An allowed push prints nothing at all, and no call relies on a positional
  // `maxsplit`, which Python 3.13 warns about on stderr.
  const lease = runHook(home, JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push --force-with-lease origin x" } }));
  assert.equal(`${lease.stdout}${lease.stderr}`, "", "an allowed push prints nothing");
  const escapes = runHook(home, JSON.stringify({ tool_name: "Bash", tool_input: { command: "printf $'\\e[1mdone\\q\\n'; git push origin x" } }));
  assert.equal(`${escapes.stdout}${escapes.stderr}`, "", "escapes Python does not know print nothing");
  assert.doesNotMatch(readFileSync(join(repo, "_core/global-template/hooks/push-guard.py"), "utf8"),
    /re\.split\([^)]*,\s*\d+\)/, "maxsplit is passed by keyword");
  assert.equal(decide(runHook(home, "not json")), "allow", "bad input fails open");
  // Over MAX_COMMAND characters the guard passes without reading; at the cap it still reads.
  const atCap = "git log " + "x ".repeat(49983) + "; git push -qf origin main";
  assert.equal(atCap.length, 100000, "the cap probe is exactly MAX_COMMAND characters");
  assert.equal(verdict("Bash", atCap), "deny", "a force push at the length cap blocks");
  assert.equal(verdict("Bash", "git log x " + atCap.slice(8)), "allow", "a force push over the length cap passes unread");
  // A timed-out hook lets the call through, so long commands must answer well inside the timeout.
  for (const repeat of [4900, 50000]) {
    const long = "git log " + "git ".repeat(repeat) + "; echo -qf | xargs git push origin main";
    const started = Date.now();
    assert.equal(verdict("Bash", long), "allow", `a ${long.length}-character command passes`);
    assert.ok(Date.now() - started < 3000, `a ${long.length}-character command answers quickly`);
  }
  // A statement near the length cap, inside nested shell strings, answers well inside the timeout.
  const wide = "sh -c \"sh -c 'git log " + "x ".repeat(9000) + "'\"; git push -qf origin main";
  const wideStart = Date.now();
  assert.equal(verdict("Bash", wide), "deny", `a ${wide.length}-character nested command blocks`);
  assert.ok(Date.now() - wideStart < 3000, "a long nested command answers quickly");
  // Many `eval` words stay linear: one check covers the rest of the statement.
  const evals = "eval ".repeat(30) + "echo push; git push -qf origin main";
  const evalStart = Date.now();
  assert.equal(verdict("Bash", evals), "deny", "a push after many eval words blocks");
  assert.ok(Date.now() - evalStart < 3000, "many eval words answer quickly");
  assert.equal(verdict("PowerShell", "# it's\ngit push origin main `\n-qf"), "deny", "PowerShell continuation after a comment");
  // Deeply nested substitutions stay linear: only the outermost groups are checked again.
  // Chained heredocs inside substitutions stay linear, with the push in a later group.
  let chain = "echo push";
  for (let j = 29; j >= 0; j--) chain = `$(cat <<E${j}\n${chain}\nE${j}\n)`;
  chain = `: ${chain} $(git push -qf origin main)`;
  const chainStart = Date.now();
  assert.equal(verdict("Bash", chain), "deny", "a push after chained heredocs blocks");
  assert.ok(Date.now() - chainStart < 3000, "chained heredocs answer quickly");
  // Every step is linear: long runs that would make a backtracking pattern retry
  // from each character answer quickly, and a push next to them still blocks.
  for (const [label, cmd, want, tool] of [
    ["digit run", "git push -f " + "1".repeat(99000), "deny"],
    ["flag letters", "git push -" + "f".repeat(99000) + ". origin main", "allow"],
    ["remote setting", "git -c remote." + "a.".repeat(49000) + " push", "allow"],
    ["case words", "case ".repeat(19000) + "; git push -qf origin main", "deny"],
    ["openers", "$( ".repeat(30000) + "; git push -qf origin main", "deny"],
    ["quotes", "\"'".repeat(49000) + "\ngit push -qf origin main", "deny"],
    ["redirects", "> ".repeat(49000) + "; git push -qf origin main", "deny"],
    ["escaped quotes", "git push -qf origin main # " + "\"\\".repeat(49980), "deny"],
    ["PowerShell escaped quotes", "git push -qf origin main # " + "\"`".repeat(49980), "deny", "PowerShell"],
    ["nested literal groups", ("(".repeat(64) + "'>>>>',".repeat(14100) + "'a'" + ")".repeat(64) +
      "; git push -qf origin main").slice(-99999), "deny", "PowerShell"]]) {
    const start = Date.now();
    assert.equal(verdict(tool || "Bash", cmd), want, `${label}: ${want}`);
    assert.ok(Date.now() - start < 3000, `${label} answers quickly`);
  }
  // PowerShell argument groups and `&` look back only to the last word, so a long command stays linear.
  const psLong = "Write-Output " + "x (y) ".repeat(3000) + "; git push -qf origin main";
  const psStart = Date.now();
  assert.equal(verdict("PowerShell", psLong), "deny", "a push after many PowerShell groups blocks");
  assert.ok(Date.now() - psStart < 3000, "many PowerShell groups answer quickly");
  // A long git option run is read once, not again from each `git` value in it.
  const optionRun = "git -c ".repeat(2800) + "xpush; git push -qf origin main";
  const optionStart = Date.now();
  assert.equal(verdict("Bash", optionRun), "deny", "a push after a long git option run blocks");
  assert.ok(Date.now() - optionStart < 3000, "a long git option run answers quickly");
  // Strings and `!` aliases that hold every later word are checked once, not once per word.
  for (const [label, unit] of [["pwsh -Command", "pwsh -c "], ["! alias", "git -c alias.a=!: a "]]) {
    const repeated = ": " + unit.repeat(30) + "push; git push -qf origin main";
    const start = Date.now();
    assert.equal(verdict("Bash", repeated), "deny", `a push after repeated ${label} words blocks`);
    assert.ok(Date.now() - start < 3000, `repeated ${label} words answer quickly`);
  }
  // The block message says how to pass text that only mentions a force push.
  const mention = runHook(home, JSON.stringify({ tool_name: "Bash", tool_input: { command: "echo git push -f" } }));
  assert.match(mention.stderr, /put that text in a file/, "the block message covers text mentions");
  // It also says how to pass a continued command whose force word is another command's.
  const continued = runHook(home, JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push origin main \\\n  && rm -rf build" } }));
  assert.equal(continued.status, 2, "a continued push with a later force word blocks");
  assert.match(continued.stderr, /put it on one line or run the push as its own command/, "the block message covers continued commands");
  const nested = "x=" + "$(echo ".repeat(2400) + ")".repeat(2400) + "; git push -qf origin main";
  const nestedStart = Date.now();
  assert.equal(verdict("Bash", nested), "deny", `a ${nested.length}-character nested command blocks`);
  assert.ok(Date.now() - nestedStart < 3000, "a deeply nested command answers quickly");
});

test("bad answers are rejected", async () => {
  const a = defaults();
  a.project.name = "../escape";
  await assert.rejects(run(a), /project name/);
});

test("the guard-hook options reject unknown values", async () => {
  const where = defaults();
  where.advanced.hookLocation = "project";
  await assert.rejects(run(where), /hook location/);
  const guard = defaults();
  guard.advanced.attributionGuard = "yes";
  await assert.rejects(run(guard), /attributionGuard/);
});

test("guard hooks and settings follow the hook location and the attribution guard", async () => {
  const settingsPath = `${STAGING}.claude/settings.json`;
  for (const hookLocation of ["repo", "home"]) {
    for (const attributionGuard of [true, false]) {
      const a = defaults({ team: true });
      Object.assign(a.advanced, { hookLocation, attributionGuard });
      const files = await run(a);
      const label = `${hookLocation}/${attributionGuard ? "guard" : "no guard"}`;
      assertClean(files);
      const repoHooks = hookLocation === "repo";
      const settings = JSON.parse(files.get(settingsPath));
      assert.equal(settings.$schema, "https://json.schemastore.org/claude-code-settings.json", label);
      assert.equal("attribution" in settings, attributionGuard, `${label}: attribution settings`);
      if (attributionGuard) assert.deepEqual(settings.attribution, { commit: "", pr: "", sessionUrl: false }, label);
      assert.equal("hooks" in settings, repoHooks, `${label}: hooks block`);
      if (repoHooks) {
        const names = (event) => settings.hooks[event].flatMap((e) => e.hooks.map((h) => h.command));
        const hookName = (c) => c.match(/exec sh "\$0" ([\w-]+)'/)[1];
        assert.deepEqual(names("PreToolUse").map(hookName),
          attributionGuard ? ["no-ai-attribution", "push-guard", "tool-rules"] : ["push-guard", "tool-rules"], label);
        assert.deepEqual(names("PostToolUse").map(hookName), ["live-check", "tool-rules"], label);
        for (const c of [...names("PreToolUse"), ...names("PostToolUse")]) {
          assert.ok(c.includes("${CLAUDE_PROJECT_DIR}/.claude/hooks/run-hook.sh"), label);
        }
      }
      assert.equal(files.has(".claude/hooks/run-hook.sh"), repoHooks, `${label}: launcher`);
      assert.equal(files.has(".claude/hooks/push-guard.py"), repoHooks, `${label}: push guard`);
      assert.equal(files.has(".claude/hooks/tool-rules.py"), repoHooks, `${label}: tool rules`);
      assert.equal(files.has(".claude/hooks/live-check.py"), repoHooks, `${label}: live check`);
      assert.equal(files.has(".claude/hooks/no-ai-attribution.py"), repoHooks && attributionGuard, `${label}: attribution guard`);
      assert.equal(files.has(`${STAGING}.gitattributes`), repoHooks, `${label}: .gitattributes`);
      if (repoHooks) {
        const attributes = files.get(`${STAGING}.gitattributes`);
        assert.match(attributes, /^\*\.sh text eol=lf$/m, label);
        assert.match(attributes, /^\.bindwright\/pristine\.json linguist-generated=true$/m, label);
      }
      assert.equal(files.get(".claude/rules/git.md").includes("No AI-attribution lines"), attributionGuard, `${label}: git.md rule`);
      // The review workflow ships unchanged; the gate's switch carries the choice.
      const gate = files.get(".github/review-gate.yml");
      assert.match(gate, attributionGuard ? /^ {2}attribution: on$/m : /^ {2}attribution: off$/m, `${label}: gate switch`);
    }
  }
});

test("shipped guard hooks match this repo's live copies byte for byte", () => {
  const read = (p) => readFileSync(join(repo, p));
  for (const name of ["run-hook.sh", "push-guard.py", "tool-rules.py", "no-ai-attribution.py", "live-check.py"]) {
    assert.ok(read(`_core/project-template/.claude/hooks/${name}`).equals(read(`.claude/hooks/${name}`)),
      `_core/project-template/.claude/hooks/${name} differs from .claude/hooks/${name}`);
  }
  for (const name of ["push-guard.py", "tool-rules.py", "no-ai-attribution.py"]) {
    assert.ok(read(`_core/global-template/hooks/${name}`).equals(read(`.claude/hooks/${name}`)),
      `_core/global-template/hooks/${name} differs from .claude/hooks/${name}`);
  }
});

test("bound guard hooks are the canonical files, unrendered", async () => {
  const files = await run(defaults());
  for (const name of ["run-hook.sh", "push-guard.py", "no-ai-attribution.py"]) {
    const src = readFileSync(join(repo, `_core/project-template/.claude/hooks/${name}`), "utf8").replace(/\r\n/g, "\n");
    assert.equal(files.get(`.claude/hooks/${name}`), src, name);
  }
});

test("the repo URL is used whole, and git.md names review-tiers.md only with AI review", async () => {
  const a = defaults();
  a.project.repoUrl = "https://github.com/me/thing";
  const on = await run(a);
  const readme = on.get("README.md") ?? on.get(`${STAGING}README.md`);
  assert.ok(readme.includes("git clone https://github.com/me/thing.git"), readme);
  // Discussions is off on a new repo, so the forms never link a page that may not exist.
  assert.ok(!on.get(".github/ISSUE_TEMPLATE/config.yml").includes("discussions"));
  assert.ok(on.has(".github/ISSUE_TEMPLATE/question.yml"));
  for (const [path, text] of on) assert.ok(!text.includes("github.com/https:"), path);
  assert.ok(on.get(".claude/rules/git.md").includes("`review-tiers.md`"));
  a.advanced.aiReview = false;
  a.advanced.deepEscalation = false;
  const off = await run(a);
  assertClean(off);
  assert.ok(!off.has(".claude/rules/review-tiers.md"));
  assert.ok(!off.has(".claude/rules/review-workflow.md"));
  assert.ok(!off.get(".claude/rules/git.md").includes("review-tiers.md"));
  assert.ok(off.get(".claude/rules/git.md").includes("CI watching lives in `token-efficiency.md`."));
});

test("the tracker decides where the hand-off lives", async () => {
  const github = await run(defaults());
  assertClean(github);
  assert.ok(github.has(".claude/rules/tracker.md"));
  assert.ok(github.has(".github/ISSUE_TEMPLATE/work-item.md"));
  assert.ok(github.get(".claude/skills/start-session/SKILL.md").includes("tracker.md"));
  assert.ok(!github.get(".claude/skills/close-session/SKILL.md").includes("-CONTEXT_"));
  assert.ok(!github.get(`${STAGING}CLAUDE.md`).includes("ROADMAP.md"));

  const a = defaults();
  a.advanced.tracker = "file";
  const file = await run(a);
  assertClean(file);
  assert.ok(!file.has(".claude/rules/tracker.md"));
  assert.ok(!file.has(".github/ISSUE_TEMPLATE/work-item.md"));
  assert.ok(file.get(".claude/skills/close-session/SKILL.md").includes("MY_PROJECT-CONTEXT_"));
  assert.ok(!file.get(".claude/skills/close-session/SKILL.md").includes("tracker.md"));
  assert.ok(file.get(`${STAGING}CLAUDE.md`).includes("ROADMAP.md"));
  // Both keep the project's own session steps, written once.
  assert.ok(github.has(".bindwright/session-steps.md") && file.has(".bindwright/session-steps.md"));
});

test("a board names a GitHub owner and a number, nothing else", async () => {
  for (const board of ["a/1", `${"a".repeat(39)}/999999`, "my-org/6"]) {
    const a = defaults();
    a.advanced.trackerProject = board;
    await run(a);
  }
  for (const board of ["a/01", `${"a".repeat(40)}/1`, "a--/1", "a/1 ", "a/$(id)"]) {
    const a = defaults();
    a.advanced.trackerProject = board;
    await assert.rejects(run(a), /trackerProject must be null/, board);
  }
});

test("a code host without GitHub ships no GitHub-only files", async () => {
  assert.ok((await run(defaults({ team: true }))).has(".github/workflows/size-check.yml"));
  for (const host of ["local", "other"]) {
    const files = await run(withoutGithub(defaults({ team: true }), host));
    assertClean(files);
    const kept = [".github/scripts/", ".github/size-check/"];
    const onGithub = [...files.keys()].filter((path) => path.startsWith(".github/"));
    assert.deepEqual(onGithub.filter((path) => !kept.some((dir) => path.startsWith(dir))), [], host);
    assert.ok(files.has(".github/scripts/size_check.py"), host);
    assert.ok(files.has(".github/size-check/exceptions.txt"), host);
  }
});

test("only a project on another code host gets the note on adapting the GitHub steps", async () => {
  const note = ".claude/rules/code-host.md";
  assert.ok(!(await run(defaults())).has(note));
  assert.ok(!(await run(withoutGithub(defaults(), "local"))).has(note));
  const other = (await run(withoutGithub(defaults(), "other"))).get(note);
  assert.match(other, /^## Reading the other rules here$/m);
  assert.match(other, /^## Left out of this setup$/m);
});

test("a local project's git rules teach save points and name no pull-request commands", async () => {
  const local = (await run(withoutGithub(defaults(), "local"))).get(".claude/rules/git.md");
  assert.match(local, /^## Save points$/m);
  assert.doesNotMatch(local, /gh pr (create|merge)/);
  const other = (await run(withoutGithub(defaults(), "other"))).get(".claude/rules/git.md");
  assert.doesNotMatch(other, /^## Save points$/m);
  assert.match(other, /gh pr create/);
});

test("answers saved before the code-host question bind as github", async () => {
  const saved = defaults({ team: true });
  delete saved.advanced.codeHost;
  const expanded = expandAnswers(saved);
  assert.equal(expanded.advanced.codeHost, "github");
  assert.deepEqual(await run(expanded), await run(defaults({ team: true })));
});
