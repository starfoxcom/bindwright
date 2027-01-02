// Turns answers into the finished file set for the user's repo root.
// `readFile(path)` returns the text of a repo-relative path (fetch in the
// browser, fs in Node), so the same code runs in both.

import { renderTemplate, fillPlaceholders } from "./render.js";
import {
  validate, flagsFor, choicesFor, valuesFor, bringsOwnHook, CHOICE_OPTIONS, DEFERRED, LICENSES,
} from "./model.js";

const CORE = "_core/project-template/";

// Files GitHub reads, left out when the code lives elsewhere.
const GITHUB_ONLY = [
  ".github/ISSUE_TEMPLATE/", ".github/PULL_REQUEST_TEMPLATE.md", ".github/CODEOWNERS.template",
];
// Files that run on GitHub Actions, left out too when the organization blocks Actions.
const ACTIONS_ONLY = [
  ".github/workflows/", ".github/review-gate.yml", ".github/review-guide.md", ".github/review-checks/",
];

// Files a repo often already has. They land in STAGING and the tailoring
// step merges them instead of the zip overwriting the user's copy.
export const MERGE_TARGETS = new Set([
  "CLAUDE.md", "README.md", "CHANGELOG.md", "ROADMAP.md", "CONTRIBUTING.md", "LICENSE", ".gitattributes",
  ".claude/settings.json",
]);
export const STAGING = ".bindwright/incoming/";
// Setup's own folder; GLOBAL and the state files below live in it too.
const OWN = ".bindwright/";

// Files for the user's ~/.claude, under the same paths there. Setup installs
// each one only with consent; the zip fallback leaves them to the reader.
export const GLOBAL = ".bindwright/global/";
const GLOBAL_CORE = "_core/global-template/";
// The attribution guard's modules, which ship beside its hook file.
export const GUARD_PACKAGE = ["__init__", "files", "routes", "shell"].map((m) => `hooks/no_ai_attribution/${m}.py`);
// The private words guard and its modules.
const PRIVATE_WORDS = ["hooks/private-words.py",
  ...["__init__", "plans", "repos", "words", "writes"].map((m) => `hooks/private_words/${m}.py`)];

// Setup's own state, which the repo keeps for /bindwright:update: the answers
// as given, and the render they produced (the base of a three-way merge, so
// an update never overwrites hand edits silently) with the template version
// and the year it used. One file each, never a mirror folder: a copy of
// .claude/ or CLAUDE.md inside the repo would load as rules and skills.
export const ANSWERS = ".bindwright/project.json";
export const PRISTINE = ".bindwright/pristine.json";

// Guard hooks and the review gate's scripts ship byte for byte: they are
// code, not templates, and the render step's blank-line folding would still
// change them.
const VERBATIM = [".claude/hooks/", ".github/scripts/", ".github/review-checks/"];

function included(path, a, flags) {
  const adv = a.advanced;
  // The review gate's scripts, settings, guide and pin check serve both tiers.
  const gate = flags.github_actions_routine_review || flags.github_actions_deep_review;
  const github = adv.tracker === "github";
  if (path.startsWith("precommit/")) return false;
  if (path.startsWith(".claude/rules/architecture/")) return false;
  // The attribution guard's package ships with its hook file.
  if (path.startsWith(".claude/hooks/no_ai_attribution/")) path = ".claude/hooks/no-ai-attribution.py";
  // Without GitHub, nothing GitHub-hosted ships. Prefixes, so the review gate's
  // `.template` sources match too; the scripts and the size-check folder run anywhere.
  if (!flags.code_host_github && GITHUB_ONLY.some((p) => path.startsWith(p))) return false;
  if (!flags.github_actions && ACTIONS_ONLY.some((p) => path.startsWith(p))) return false;
  const byFile = {
    "CONTRIBUTING.md": a.team,
    ".github/CODEOWNERS.template": a.team,
    ".github/PULL_REQUEST_TEMPLATE.md": a.team || a.client,
    "LICENSE.template": flags.license_file,
    ".claude/rules/collaboration.md": a.team,
    ".claude/rules/code-host.md": flags.code_host_other || flags.github_no_actions,
    ".claude/rules/local-review.md": flags.local_review,
    ".claude/rules/confidentiality.md": adv.confidentiality,
    ".claude/rules/clean-room.md": adv.cleanRoom,
    ".claude/rules/shipped-text.md": adv.plainWriting,
    ".claude/rules/visual.md": adv.uiRule,
    ".claude/rules/screens.md": adv.uiRule,
    ".claude/rules/review-tiers.md": adv.aiReview,
    ".claude/rules/review-workflow.md": adv.aiReview,
    ".claude/rules/tracker.md": github,
    ".github/ISSUE_TEMPLATE/work-item.md": github,
    ".claude/scripts/research-adherence.py": flags.code_research_count,
    "docs/ci-watching.md": flags.ci_checks,
    ".github/scripts/size_check.py": flags.code_size_check,
    ".github/workflows/size-check.yml": flags.code_size_check,
    ".github/size-check/exceptions.txt": flags.code_size_check,
    ".github/scripts/leftover_branches.py": flags.code_host_github,
    ".github/scripts/public_roadmap.py": flags.public_roadmap,
    ".github/public-roadmap.json": flags.public_roadmap,
    ".github/workflows/claude-code-review.yml.template": flags.github_actions_routine_review,
    ".github/workflows/claude.yml.template": flags.github_actions_deep_review,
    ".github/scripts/review_gate.py": gate,
    ".github/scripts/pick_account.py": gate,
    ".github/scripts/setup-review-gate.sh": gate,
    ".github/scripts/set-review-tokens.sh": gate,
    ".github/scripts/pin_check.py": gate,
    ".github/review-checks/bindwright_templates.py": gate,
    ".github/workflows/pin-check.yml": gate,
    ".github/review-gate.yml.template": gate,
    ".github/review-guide.md.template": gate,
    "REVIEW.md": gate && flags.github_actions,
    ".claude/hooks/run-hook.sh": flags.guard_hooks_repo,
    ".claude/hooks/push-guard.py": flags.guard_hooks_repo,
    ".claude/hooks/tool-rules.py": flags.guard_hooks_repo,
    ".claude/hooks/live-check.py": flags.guard_hooks_repo,
    ".claude/hooks/stop-checks.py": flags.guard_hooks_repo,
    ".claude/stop-checks.txt.template": flags.guard_hooks_repo,
    ".claude/hooks/no-ai-attribution.py": flags.guard_hooks_repo && flags.attribution_guard,
    ".github/scripts/version_check.py": flags.version_check,
    ".github/scripts/changelog_compile.py": flags.changelog_fragments,
    "changelog.d/README.md": flags.changelog_fragments,
    "CHANGELOG.md": adv.changelog,
    "ROADMAP.md": flags.roadmap,
    ".claude/hooks/version-check.py": flags.guard_hooks_repo && flags.version_check,
    ".gitattributes": flags.guard_hooks_repo,
  };
  return path in byFile ? byFile[path] : true;
}

// The writing rule keeps its default globs in its own frontmatter, so setups
// that never set `shippedTextPaths` render it untouched. A project list
// replaces that `paths:` block; a template whose header lost that shape
// fails the bind instead of shipping the defaults silently.
const SHIPPED_TEXT_RULE = ".claude/rules/shipped-text.md";
const PATHS_BLOCK = /^---\npaths:\n(?: {2}- .*\n)+---\n/;

function withPaths(text, globs, file) {
  if (!PATHS_BLOCK.test(text)) throw new Error(`${file}: no paths frontmatter to replace`);
  // A function replacement, so a `$` in a glob is never read as `$&` or `$1`.
  return text.replace(PATHS_BLOCK, () => `---\npaths:\n${globs.map((g) => `  - "${g}"\n`).join("")}---\n`);
}

function destination(path) {
  const dest = path.replace(/\.template$/, "");
  return MERGE_TARGETS.has(dest) ? STAGING + dest : dest;
}

// Returns [{ src, dest }] with repo-relative src paths.
export function planFiles(answers, coreFiles, precommitProfiles) {
  const a = validate(answers);
  const flags = flagsFor(a);
  const plan = coreFiles
    .filter((p) => included(p, a, flags))
    .map((p) => ({ src: CORE + p, dest: destination(p) }));
  if (a.advanced.architecture !== "none") {
    plan.push({
      src: `${CORE}.claude/rules/architecture/${a.advanced.architecture}.md`,
      dest: ".claude/rules/architecture.md",
    });
  }
  if (a.advanced.precommit !== "none") {
    const profile = precommitProfiles[a.advanced.precommit];
    for (const file of [profile, ...(profile.extra_files ?? [])]) {
      plan.push({ src: CORE + file.template_ref, dest: file.config_filename });
    }
  }
  // Plain code-unit order: localeCompare depends on the browser's locale,
  // and the Python twin sorts the same way.
  return plan.sort((x, y) => (x.dest < y.dest ? -1 : x.dest > y.dest ? 1 : 0));
}

// The ~/.claude files, as [dest, text] under GLOBAL: the global CLAUDE.md
// additions, the memory index, the push guard, the builder agent, the reply
// style, the session-title, browser-leftovers and private-words hooks, the attribution guard when
// the guards live in ~/.claude, and the research hook for a tool without its own.
async function globalFiles(a, ctx, readFile) {
  const verbatim = async (p) => (await readFile(GLOBAL_CORE + p)).replace(/\r\n/g, "\n");
  const render = async (p) => renderTemplate(await readFile(GLOBAL_CORE + p), ctx, GLOBAL_CORE + p);
  const out = [
    ["CLAUDE.md.additions", await render("CLAUDE.md.additions")],
    ["memory/MEMORY.md", await render("memory-template/MEMORY.md")],
    ["hooks/push-guard.py", await verbatim("hooks/push-guard.py")],
    ["hooks/tool-rules.py", await verbatim("hooks/tool-rules.py")],
    ["hooks/session-title.py", await verbatim("hooks/session-title.py")],
    ["hooks/browser-leftovers.py", await verbatim("hooks/browser-leftovers.py")],
    ...await Promise.all(PRIVATE_WORDS.map(async (p) => [p, await verbatim(p)])),
    ["hooks/reply-style.py", await verbatim("hooks/reply-style.py")],
    ["hooks/update-notice.py", await verbatim("hooks/update-notice.py")],
    ["agents/builder.md", await verbatim("agents/builder.md")],
    ["output-styles/straight-talk.md", await verbatim("output-styles/straight-talk.md")],
  ];
  if (!ctx.flags.guard_hooks_repo && ctx.flags.attribution_guard) {
    for (const p of ["hooks/no-ai-attribution.py", ...GUARD_PACKAGE]) out.push([p, await verbatim(p)]);
  }
  const profiles = JSON.parse(await readFile(`${GLOBAL_CORE}hooks/code-research-profiles.json`));
  const hook = profiles[a.advanced.codeResearch].hook;
  if (hook.source === "bindwright" && !bringsOwnHook(a.advanced)) {
    // The custom profile's fields name the tool through placeholders of their own.
    const field = (k) => fillPlaceholders(hook[k], ctx.values, ctx.deferred, `profile hook ${k}`);
    const values = {
      ...ctx.values,
      TOOLS_CODE_RESEARCH_DETECTION_MODE: field("detection_mode"),
      TOOLS_CODE_RESEARCH_DETECTION_TARGET: field("detection_target"),
      TOOLS_CODE_RESEARCH_SEQUENCE_BULLETS: field("sequence_bullets"),
    };
    const src = `${GLOBAL_CORE}hooks/code-research-first.py.template`;
    out.push([`hooks/${field("filename_basename")}.py`, renderTemplate(await readFile(src), { ...ctx, values }, src)]);
  }
  return out.map(([dest, text]) => [GLOBAL + dest, text]);
}

const byDest = ([x], [y]) => (x < y ? -1 : x > y ? 1 : 0);

// Two-space JSON with a final newline; bind.py's _state_json writes the same bytes.
export const stateJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

// The state files for a bind's repo files: each under the path it belongs
// at, staged or not. The ~/.claude files are not the repo's, and setup's own
// files (session-steps.md) are the project's from the start, never merged.
function stateFiles(answers, files, version, year) {
  const pristine = files
    .filter(([dest]) => dest.startsWith(STAGING) || !dest.startsWith(OWN))
    .map(([dest, text]) => [dest.startsWith(STAGING) ? dest.slice(STAGING.length) : dest, text])
    .sort(byDest);
  return [
    [ANSWERS, stateJson(answers)],
    [PRISTINE, stateJson({ version, year, files: Object.fromEntries(pristine) })],
  ];
}

// Returns a Map of dest path -> rendered text, in plain code-unit order.
// `version` is the template version recorded in the pristine render.
export async function bind(answers, { readFile, coreFiles, year, version = null }) {
  const a = validate(answers);
  const precommitProfiles = JSON.parse(await readFile(`${CORE}precommit/precommit-profiles.json`));
  const values = valuesFor(a, { year });
  if (a.advanced.precommit !== "none") {
    const p = precommitProfiles[a.advanced.precommit];
    values.TOOLS_PRECOMMIT_NAME = a.advanced.precommit;
    values.TOOLS_PRECOMMIT_URL = p.url;
  }
  const licenseText = await readFile(`_core/licenses/${LICENSES[a.project.license]}`);
  const ctx = { flags: flagsFor(a), choices: choicesFor(a), options: CHOICE_OPTIONS, values, deferred: DEFERRED };
  values.LICENSE_BODY = renderTemplate(licenseText, ctx, "license").trimEnd();

  const out = new Map();
  for (const { src, dest } of planFiles(a, coreFiles, precommitProfiles)) {
    const text = await readFile(src);
    out.set(dest, VERBATIM.some((p) => dest.startsWith(p))
      ? text.replace(/\r\n/g, "\n")
      : renderTemplate(text, ctx, src));
  }
  if (out.has(SHIPPED_TEXT_RULE) && a.advanced.shippedTextPaths) {
    out.set(SHIPPED_TEXT_RULE, withPaths(out.get(SHIPPED_TEXT_RULE), a.advanced.shippedTextPaths, SHIPPED_TEXT_RULE));
  }
  const files = [...out, ...(await globalFiles(a, ctx, readFile))];
  return new Map([...files, ...stateFiles(answers, files, version, values.YEAR)].sort(byDest));
}
