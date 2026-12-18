"""Tests for .github/scripts/review_gate.py, the review gate's shared logic."""

import base64
import contextlib
import io
import json
import os
import re
import runpy
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, ".github", "scripts"))
import review_gate as gate  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "tools"))
import github_writes  # noqa: E402

# The real workflow check, kept before the upsert tests stand in for it.
READY_CHECK = gate._statuses_ready

SCRIPT = os.path.join(ROOT, ".github", "scripts", "review_gate.py")
MARK = r"Code Review[^a-zA-Z]+claude-code-templates"
with open(os.path.join(ROOT, ".github", "review-gate.yml"), encoding="utf-8") as _fh:
    # This repo's own always-reviewed paths, from its gate settings.
    ALWAYS = gate.settings(_fh.read())["triage.always_review"]


def triage(paths, incomplete=False):
    return gate.triage(paths, incomplete, ALWAYS)


def comment(body, at="2026-10-21T10:00:00Z", login="claude[bot]"):
    return {"user": {"login": login}, "created_at": at, "body": body}


class Triage(unittest.TestCase):
    def test_reviewable_and_not(self):
        self.assertTrue(triage(["engine/bind.js"]))
        self.assertTrue(triage(["_core/project-template/CLAUDE.md"]))
        self.assertTrue(triage(["plugin/skills/setup/SKILL.md"]))
        self.assertFalse(triage(["README.md", "docs/v2/PLAN.md"]))
        self.assertFalse(triage(["assets/logo.PNG", "fonts/geist.woff2", "docs/a.jpeg"]))
        self.assertFalse(triage([]))

    def test_anything_but_markdown_images_and_fonts_is_reviewed(self):
        for path in ("tools/run.sh", ".gitattributes", ".lfsconfig", "assets/logo.svg",
                     "LICENSE", "VERSION", "index.html", "package-lock.json"):
            with self.subTest(path=path):
                self.assertTrue(gate.triage(["README.md", path]))

    def test_only_the_review_workflow_never_counts(self):
        self.assertFalse(gate.triage([".github/workflows/claude-code-review.yml", "CHANGELOG.md"]))
        for path in (".github/workflows/claude-code-review.yaml",
                     ".github/workflows/helper.sh", ".github/workflows/lib/action.yml", ".github/workflows/sub/x.py",
                     ".github/workflows/tests.yml", ".github/workflows/pages.yaml", ".github/workflows/claude.yml",
                     ".github/workflows/claude-deploy.yml", ".github/workflows/sub/claude-code-review.yml"):
            with self.subTest(path=path):
                self.assertTrue(gate.triage([path]))

    def test_always_reviewed_paths_count_whatever_the_file_type(self):
        for path in (".github/scripts/json.pyc", ".github/scripts/run.sh", "_core/notes.md",
                     "_core/project-template/README.md", ".github/review-gate.yml", "plugin/README.md",
                     "CLAUDE.md", "engine/CLAUDE.md", ".claude/rules/git.md", ".claude/skills/find/SKILL.md",
                     "plugin/skills/setup/SKILL.md", "_core/x/logo.png",
                     "_Core/project-template/.claude/rules/zz.md", "Plugin/x/notes.md", "plugin/x.MD",
                     "CLAUDE.local.md", "engine/claude.LOCAL.md",
                     "engine/.claude/skills/x/SKILL.md", "a/b/.Claude/rules/r.md"):
            with self.subTest(path=path):
                self.assertTrue(triage([path]))
        self.assertFalse(triage([".github/notes.md", "docs/redesign/x.md", "docs/a.claude/x.md", "docs/xclaude.md"]))

    def test_the_gates_own_paths_need_no_setting(self):
        for path in (".github/scripts/notes.md", ".claude/rules/git.md", "a/.claude/x.md",
                     "CLAUDE.md", "engine/CLAUDE.local.md", "AGENTS.md", "engine/agents.md",
                     "REVIEW.md", "engine/review.md", ".github/review-guide.md", ".GitHub/Review-Guide.MD"):
            with self.subTest(path=path):
                self.assertTrue(gate.triage([path]))
        for path in ("_core/x.md", "docs/preview.md", "SETUP.md", "redesign/a.md", "docs/review-guide.md",
                     ".github/review-guide.md.bak.md", "x/.github/review-guide.md", "docs/subagents.md"):
            with self.subTest(path=path):
                self.assertFalse(gate.triage([path]))

    def test_a_project_setting_adds_paths(self):
        self.assertTrue(gate.triage(["docs/security/runbook.md"], always_review="docs/security/"))
        self.assertTrue(gate.triage(["Docs/Security/a/b.MD"], always_review="docs/security/"))
        self.assertTrue(gate.triage(["guide/x.md"], always_review="README.md, guide/*.md"))
        self.assertTrue(gate.triage(["guide/a/x.md"], always_review="guide/*.md"))
        self.assertFalse(gate.triage(["docs/securityx.md", "docs/other/a.md"], always_review="docs/security/"))
        self.assertFalse(gate.triage([".github/workflows/claude-code-review.yml"], always_review=".github/"))

    def test_the_setting_comes_from_the_file(self):
        with tempfile.TemporaryDirectory() as d:
            files, settings = os.path.join(d, "files.txt"), os.path.join(d, "gate.yml")
            with open(files, "w", encoding="utf-8") as fh:
                fh.write("docs/security/runbook.md\n")
            with open(settings, "w", encoding="utf-8") as fh:
                fh.write("triage:\n  always_review: docs/security/\n")
            run = lambda *extra: subprocess.run([sys.executable, "-I", SCRIPT, "triage", files, *extra],
                                                capture_output=True, text=True).stdout.strip()
            self.assertEqual(run("--file", settings), '{"review": true}')
            self.assertEqual(run("--file", os.path.join(d, "none.yml")), '{"review": false}')
            with open(settings, "w", encoding="utf-8") as fh:
                fh.write("triage:\n  always_review: docs/<x>\n")
            self.assertIn('"error"', run("--file", settings))

    def test_an_incomplete_listing_is_reviewed(self):
        self.assertTrue(triage(["README.md"], incomplete=True))
        self.assertTrue(triage(["docs/%d.md" % i for i in range(gate.LISTING_CAP)]))
        self.assertFalse(triage(["docs/%d.md" % i for i in range(gate.LISTING_CAP - 1)]))


CHECKS_DIR = os.path.join(ROOT, ".github", "review-checks")


class ReviewChecks(unittest.TestCase):
    """This repo's own pre-screen checks (prescreen.dir), run as the
    Project pre-screen job runs them: FILES DIFF, from the PR's checkout."""

    def run_check(self, name, files, contents):
        with tempfile.TemporaryDirectory() as d:
            for path, text in contents.items():
                os.makedirs(os.path.join(d, os.path.dirname(path)), exist_ok=True)
                with open(os.path.join(d, path), "w", encoding="utf-8") as fh:
                    fh.write(text)
            with open(os.path.join(d, "files.txt"), "w", encoding="utf-8") as fh:
                fh.write("".join(f + "\n" for f in files))
            open(os.path.join(d, "pr.diff"), "w").close()
            p = subprocess.run([sys.executable, "-I", os.path.join(CHECKS_DIR, name), "files.txt", "pr.diff"],
                               cwd=d, capture_output=True, text=True)
            return p.returncode, p.stdout

    def test_the_settings_name_this_folder(self):
        with open(os.path.join(ROOT, ".github", "review-gate.yml"), encoding="utf-8") as fh:
            self.assertEqual(gate.settings(fh.read())["prescreen.dir"], ".github/review-checks")

    def test_toggle_markers(self):
        t = "_core/project-template/x.md"
        code, out = self.run_check("template_markers.py", [t, "missing.md"],
                                   {t: "<!-- TOGGLE:a START -->\n<!-- TOGGLE:b START --><!-- TOGGLE:b END -->\n"})
        self.assertEqual((code, out.strip()), (1, "TOGGLE_UNBALANCED: %s: name=a START=1 END=0" % t))
        self.assertEqual(self.run_check("template_markers.py", [t], {t: "<!-- TOGGLE:a START -->x<!-- TOGGLE:a END -->"})[0], 0)
        self.assertEqual(self.run_check("template_markers.py", ["docs/x.md"], {"docs/x.md": "<!-- TOGGLE:a START -->"})[0], 0)

    def test_placeholders(self):
        t = "_core/project-template/y.md.template"
        code, out = self.run_check("template_placeholders.py", [t], {t: "{{PROJECT_NAME}} {{NOPE_THING}}"})
        self.assertEqual(code, 1)
        self.assertIn("{{NOPE_THING}}", out)
        self.assertNotIn("PROJECT_NAME", out)
        self.assertEqual(self.run_check("template_placeholders.py", ["docs/z.md"], {"docs/z.md": "{{NOPE}}"})[0], 0)

    def test_template_names(self):
        # Names a check could not open from the one-per-line list fail.
        names = runpy.run_path(os.path.join(CHECKS_DIR, "template_names.py"))
        for name in (b"a\nb.md", b"a\rb.md", b"tab\tx.md", b"n\xe9.md", b"del\x7f.md"):
            with self.subTest(name=name):
                self.assertTrue(names["odd"](name))
        for name in (b"README.md.template", "caf\u00e9.md".encode(), b"with space.md"):
            with self.subTest(name=name):
                self.assertFalse(names["odd"](name))
        t = "_core/project-template/x/y.md"
        self.assertEqual(self.run_check("template_names.py", [t], {t: "x"})[0], 0)


class Verdict(unittest.TestCase):
    def pages(self, *pages):
        return "\n".join(json.dumps(p) for p in pages)

    def test_last_matching_bot_comment_and_its_last_verdict_line(self):
        text = self.pages(
            [comment("## Code Review — claude-code-templates\n🔴 Blocking — must fix", "2026-10-21T09:00:00Z")],
            [comment("## Code Review — claude-code-templates\nAll clear 🟢 so far\n...\n🔴 Blocking — must fix"),
             comment("## Code Review — claude-code-templates\n🟢 LGTM", login="someone"),
             comment("unrelated 🟢")])
        self.assertEqual(gate.verdict(text, "2026-10-21T09:30:00Z", "routine", MARK),
                         {"verdict": "block", "line": "🔴 Blocking — must fix"})

    def test_older_than_the_run_or_without_a_verdict_is_missing(self):
        old = self.pages([comment("## Code Review — claude-code-templates\n🟢 LGTM", "2026-10-21T08:00:00Z")])
        self.assertEqual(gate.verdict(old, "2026-10-21T09:00:00Z", "routine", MARK)["verdict"], "missing")
        none = self.pages([comment("## Code Review — claude-code-templates\nLooks fine overall.")])
        self.assertEqual(gate.verdict(none, "2026-10-21T09:00:00Z", "routine", MARK)["verdict"], "missing")
        self.assertEqual(gate.verdict("", "2026-10-21T09:00:00Z", "routine", MARK)["verdict"], "missing")

    def test_a_long_run_of_markup_reads_in_linear_time(self):
        # A comment can be 65,536 characters; a pattern that backtracks over
        # every split of a run would hang the verdict step.
        for seed in (" ", "_", "*", "#", "-", "[ ]", ":", "—", "> ", "`a`", "x"):
            line = (seed * 60000)[:60000]
            started = time.perf_counter()
            gate._line("## Deep review\n" + line + "Blockin\n🟢 LGTM")
            gate._line(line)
            self.assertLess(time.perf_counter() - started, 2, repr(seed))

    def test_the_actions_footer_under_the_verdict_is_skipped(self):
        for tail in ("", "\n\n---\n[View job](https://github.com/o/r/actions/runs/1) · "
                     "[Branch](https://github.com/o/r/tree/b)", "\n · `fix/x`", "\n• [Branch](https://github.com/o/r/tree/b)  ",
                     "\n---\n[View job](https://github.com/o/r/actions/runs/1)\n***",
                     "\n\n---\n · branch [`feat/x`](https://github.com/o/r/tree/feat/x)", "\n--- · `chore/x`",
                     "\n · `fix/x` ·", "\n• Branch: `fix/x`", "\n ·", "\n--- · [branch](https://github.com/o/r/tree/b)",
                     "\n[View job](https://github.com/o/r/actions/runs/1) · Branch: [`b`](https://github.com/o/r/tree/b)"):
            body = "**Claude finished**\n\n🟢 LGTM" + tail
            self.assertEqual(gate._line(body)[:2], ("pass", "🟢 LGTM"), tail)
        body = "**Claude finished**\n\n## 🟢 All clear\nVerdict = Blocking\n---\n[View job](https://github.com/o/r/actions/runs/1)"
        self.assertEqual(gate._line(body)[0], "missing")

    def test_a_trailing_line_with_words_is_the_last_line(self):
        # Only lines that say nothing are skipped: an open item, a bullet with
        # words or a link followed by text ends the comment and is missing.
        for tail in ("\n- [ ] `a.py:12` drops the filter, fix before merge", "\n- [x] Post verdict",
                     "\n• Actually this needs changes: a.py:12", "\n· request changes: fix a.py",
                     "\n---\n• Request changes", "\n[View job](https://github.com/o/r/actions/runs/1) request changes",
                     "\n· `fix/x` must change", "\n[Docs](https://example.com/x)", "\n· `must fix a.py`",
                     "\n· [fix this](https://github.com/o/r/pull/1)", "\n***bold claim***",
                     "\n`DO-NOT-MERGE`", "\n[Changes_requested](https://github.com/o/r/pull/1)",
                     "\n--- `wip`", "\n· `must-fix-a.py:12`", "\n· [Changes](https://github.com/o/r/pull/1)"):
            body = "## Code Review — claude-code-templates\n### 🟢 All clear on hooks" + tail
            self.assertEqual(gate._line(body)[0], "missing", tail)
        # A glyph anywhere in a link keeps the line: it is never a footer.
        for tail in ("\n · [View job](https://github.com/o/r🔴/actions/runs/1)",
                     "\n · [`b`](https://github.com/o🔴/r/tree/b)"):
            self.assertEqual(gate._line("## Deep review\n🟢 LGTM" + tail)[0], "block", tail)

    def test_a_red_on_the_last_glyph_line_blocks_without_a_verdict_line(self):
        # Never missing: a missing deep verdict starts a second review that
        # could bury the 🔴.
        for body, line in (
                ("## Deep review\nx\n**Verdict — 🔴 request changes**\n\nHappy to re-check after a fix.",
                 "**Verdict — 🔴 request changes**"),
                ("## Deep review\nx\nVerdict: 🔴 the writer races in a.py:40\nHappy to re-check.",
                 "Verdict: 🔴 the writer races in a.py:40"),
                ("## Deep review\n🟢 hooks\nFinal verdict 🔴 — a.py:40 races\n- [x] Post verdict",
                 "Final verdict 🔴 — a.py:40 races")):
            self.assertEqual(gate._line(body), ("block", line, "glyph"))
        self.assertEqual(gate._line("## Deep review\nVerdict: 🔴 x\n🟢 hooks are fine\nThanks")[0], "block")

    def test_a_quoted_verdict_is_not_this_reviews_verdict(self):
        body = "## Deep review\nThe writer races in a.py:40; this must be fixed.\nThe routine review said:\n> 🟢 LGTM"
        self.assertEqual(gate._line(body)[0], "missing")
        self.assertEqual(gate._line("## Deep review\n> 🔴 Blocking — x")[0], "block")

    def test_the_last_glyph_line_decides_and_a_glyphless_blocking_blocks(self):
        head = "## Code Review — claude-code-templates\n"
        alone = "no 🔴/🟢 line; a line opening with Blocking"
        over, red = "a line opening with Blocking outranks the 🟢 line", "a 🔴 line outranks the 🟢 line"
        cases = [
            # (routine comment body, verdict, line, recovered)
            (head + "**Blocking** — hook is not POSIX-portable", "block",
             "**Blocking** — hook is not POSIX-portable", alone),
            (head + "The 🔴 from the last pass is fixed.\n🟢 LGTM", "pass", "🟢 LGTM", None),
            (head + "The format is \"🟢 LGTM\".\n🔴 Must fix: hook is not portable", "block",
             "🔴 Must fix: hook is not portable", None),
            # No line opens with a glyph: a 🔴 on the last glyph line still blocks.
            (head + "Post a binary 🔴/🟢 verdict", "block", "Post a binary 🔴/🟢 verdict", None),
            (head + "Post a binary verdict 🟢 or not", "missing", "", None),
            ("**Code Review - claude-code-templates**\n🟢 LGTM", "pass", "🟢 LGTM", None),
            ("## code review — Claude-Code-Templates\n🟢 LGTM", "pass", "🟢 LGTM", None),
            # A dropped glyph next to a 🟢 elsewhere still blocks.
            (head + "**Blocking** — must fix\nOnce fixed, this is 🟢 LGTM.", "block", "**Blocking** — must fix", over),
            (head + "## 🟢 All clear on hooks\nBlocking: the writer races", "block", "Blocking: the writer races", over),
            # A verdict line with a 🟢 heading after it, and list-style tags.
            (head + "🔴 Blocking — the writer races\n## 🟢 All clear on hooks", "block",
             "🔴 Blocking — the writer races", red),
            (head + "1. **Blocking** — drops the filter\n## 🟢 All clear on hooks", "block",
             "1. **Blocking** — drops the filter", over),
            (head + "- **[Blocking]** — drops the filter", "block", "- **[Blocking]** — drops the filter", alone),
            (head + "> Blocking: the writer races\n🟢 LGTM", "block", "> Blocking: the writer races", over),
            (head + "+ Blocking — drops the filter\n🟢 LGTM", "block", "+ Blocking — drops the filter", over),
            (head + "[Blocking] — drops the filter", "block", "[Blocking] — drops the filter", alone),
            (head + "_Blocking_ — drops the filter\n🟢 LGTM", "block", "_Blocking_ — drops the filter", over),
            # A 🔴 Blocking list item between a 🟢 recap and a 🟢 heading.
            (head + "The routine tier said 🟢 LGTM.\n1. 🔴 **Blocking** — drops the filter\n"
             "## 🟢 All clear on hooks", "block", "1. 🔴 **Blocking** — drops the filter", red),
            (head + "- 🔴 Blocking — drops the filter\n🟢 LGTM", "block", "- 🔴 Blocking — drops the filter", red),
            # A 🔴 after any bullet blocks too: prose naming a 🔴 keeps it in backticks.
            (head + "  - 🔴 when any finding exists: checked\n🟢 LGTM", "block", "- 🔴 when any finding exists: checked", red),
            (head + "* 🔴 when any finding exists: checked\n🟢 LGTM", "block", "* 🔴 when any finding exists: checked", red),
            (head + "+ 🔴 when any finding exists: checked\n🟢 LGTM", "block", "+ 🔴 when any finding exists: checked", red),
            (head + "1. 🔴 when any finding exists: checked\n🟢 LGTM", "block", "1. 🔴 when any finding exists: checked", red),
            (head + "> 🔴 when any finding exists: checked\n🟢 LGTM", "block", "> 🔴 when any finding exists: checked", red),
            (head + "- 🔴 `hook.sh:12` — raised earlier, now fixed\n🟢 LGTM", "block", "- 🔴 `hook.sh:12` — raised earlier, now fixed", red),
            (head + "- `🔴` when any finding exists: checked\n🟢 LGTM", "pass", "🟢 LGTM", None),
            # A label then "Blocking" in any case blocks; a hyphenated word does not.
            (head + "## 🟢 All clear\n**Verdict:** blocking — must fix", "block",
             "**Verdict:** blocking — must fix", over),
            (head + "**VERDICT:** BLOCKING\n🟢 LGTM", "block", "**VERDICT:** BLOCKING", over),
            (head + "- `a.py:1` — Blocking: the writer races\n🟢 LGTM", "block",
             "- `a.py:1` — Blocking: the writer races", over),
            (head + "Non-blocking: none\n🟢 LGTM", "pass", "🟢 LGTM", None),
            # After a dash only "Blocking"/"BLOCKING" counts: the adjective in prose passes.
            (head + "**Change 3 — blocking verdict output summary (~line 244):**\n🟢 LGTM", "pass", "🟢 LGTM", None),
            (head + "- Step 2 – blocking call removed\n🟢 LGTM", "pass", "🟢 LGTM", None),
            (head + "**Verdict** — BLOCKING\n🟢 LGTM", "block", "**Verdict** — BLOCKING", over),
            # A lower-case "blocking" after a dash or a 🔴 is a verdict unless a word
            # or a code span follows it; "finding" and "issue" still make it one.
            (head + "#### Finding \u2014 blocking\n🟢 LGTM", "block", "#### Finding \u2014 blocking", over),
            (head + "- **#1 (threading) \u2014 blocking, real correctness bug.**\n🟢 LGTM",
             "block", "- **#1 (threading) \u2014 blocking, real correctness bug.**", over),
            (head + "**`a.json` \u2014 blocking finding:**\n🟢 LGTM", "block",
             "**`a.json` \u2014 blocking finding:**", over),
            (head + "Verdict 🔴 blocking\n🟢 LGTM", "block", "Verdict 🔴 blocking", over),
            (head + "### 4. Invariant 3 \u2014 blocking `wait()` in the loop\n🟢 LGTM", "pass", "🟢 LGTM", None),
            # Emphasis or a bracket before the next word keeps it prose; "finding" still counts.
            (head + "- `x.py:3` — blocking **I/O** in the event loop\n🟢 LGTM", "pass", "🟢 LGTM", None),
            (head + "Change 3 — blocking (synchronous) writes\n🟢 LGTM", "pass", "🟢 LGTM", None),
            (head + "Change 3 — blocking _output_\n🟢 LGTM", "pass", "🟢 LGTM", None),
            # A double-backtick span quoting a backtick stays code: no label after it.
            (head + "- The class `` [^`] `` excludes backticks, so `- [ ] Blocking` stays quoted.\n🟢 LGTM", "pass", "🟢 LGTM", None),
            (head + "| ``(?i:blocking)`` | lower-case after a dash |\n🟢 LGTM", "pass", "🟢 LGTM", None),
            (head + "**`a.json` — blocking **finding**:**\n🟢 LGTM", "block",
             "**`a.json` — blocking **finding**:**", over),
            (head + "**Verdict** — blocking.\n🟢 LGTM", "block", "**Verdict** — blocking.", over),
            (head + "- `a.py:1` 🔴 Blocking: race\n🟢 LGTM", "block", "- `a.py:1` 🔴 Blocking: race", over),
            (head + "\u26a0\ufe0f Blocking — race\n🟢 LGTM", "block", "\u26a0\ufe0f Blocking — race", over),
            (head + "| [ ] " * 200 + "| ok\n🟢 LGTM", "pass", "🟢 LGTM", None),
            # A glyph-less verdict under a 🟢 heading is missing, never a pass.
            (head + "## 🟢 All clear on hooks\nVerdict = request changes", "missing", "", None),
            (head + "## 🟢 All clear on hooks\n\u274c Request changes", "missing", "", None),
            (head + "🟢 LGTM\nThanks!", "missing", "", None),
            # Bold, italics and headings are markup, not bullets: they open.
            (head + "**🔴 Blocking — the writer races**\n## 🟢 All clear on hooks", "block",
             "**🔴 Blocking — the writer races**", red),
            (head + "*🔴 the writer races*\n🟢 LGTM", "block", "*🔴 the writer races*", red),
            (head + "# 🔴 the writer races\n🟢 LGTM", "block", "# 🔴 the writer races", red),
            (head + "Blockings and Blockingly are not the word.\n🟢 LGTM", "pass", "🟢 LGTM", None),
            # Fails closed on a heading that opens with the word: none of the
            # repo's 513 passing verdicts to 2026-10-22 had one.
            (head + "## Blocking findings\nNone.\n🟢 LGTM", "block", "## Blocking findings", over),
            # A bare LGTM never passes: prose opens the same way.
            (head + "LGTM", "missing", "", None), (head + "no blocking issues found", "missing", "", None),
            (head + "LGTM otherwise, but the END marker must be fixed", "missing", "", None),
            # A 🔴 after a label or opening a table cell blocks a later 🟢; a 🟢 passes only as 🟢 LGTM.
            (head + "**Verdict**: 🔴 must fix\n🟢 LGTM", "block", "**Verdict**: 🔴 must fix", red),
            (head + "**Verdict**: 🔴must fix\n🟢 LGTM", "block", "**Verdict**: 🔴must fix", red),
            *[(head + b + "\n🟢 LGTM", "block", b, over if "Blocking" in b else red) for b in (
                "| a.py:3 | 🔴 race in the writer |", "writer race | 🔴 must fix", "writer race — 🔴 must fix",
                "| ``a`b`` | 🔴 race |", "| a ` b | 🔴 race |", "``a`b`` — 🔴 race", "writer race 🔴 Blocking",
                "`a.py:1`- Blocking: x", "a.py:3 — Blocking`foo` races", "| a ` b | 🔴 ``c`` |",
                "| a \\\\` b | 🔴 x |", "| \\\\`a.py` | 🔴 race |", "\\\\`a.py`: 🔴 must fix", "for \\`x: 🔴 fix")],
            *[(head + b + "\n🟢 LGTM", "pass", "🟢 LGTM", None) for b in (
                "| a.py:3 | `🔴` is the glyph |", "| shape | `| a.py:3 | 🔴 race |` | `a \\| 🔴` |",
                "| x | ``a | 🔴`` |", "It follows § After a 🔴 in the rules.")],
            (head + "**🟢 LGTM.**", "pass", "**🟢 LGTM.**", None),
            (head + "🟢 LGTM with caveats", "block", "🟢 LGTM with caveats", None),
            (head + "## 🟢 All clear on hooks", "block", "## 🟢 All clear on hooks", None),
            # Without its heading a comment is never the routine verdict.
            ("Review done.\n🟢 LGTM", "missing", "", None), ("Review done.\n🔴 Blocking — race", "missing", "", None)]
        for body, result, line, recovered in cases:
            with self.subTest(body=body):
                got = gate.verdict(self.pages([comment(body)]), "2026-10-21T09:00:00Z", "routine", MARK)
                want = {"verdict": result, "line": line}
                if recovered:
                    want["recovered"] = recovered
                self.assertEqual(got, want)

    def test_requests_and_tracking_comments_are_never_the_routine_verdict(self):
        text = self.pages([
            comment("## Code Review — claude-code-templates\n🟢 LGTM", "2026-10-21T09:10:00Z"),
            comment("@claude review this PR — depth pass on the Code Review — claude-code-templates gate.\n"
                    "🔴 Blocking when ANY real finding exists", "2026-10-21T09:11:00Z"),
            comment("Claude Code is working… <img src=\"spinner\">\n🔴 Blocking", "2026-10-21T09:12:00Z"),
            comment("**Claude encountered an error** — [View job](x)\n🔴 Blocking", "2026-10-21T09:13:00Z")])
        self.assertEqual(gate.verdict(text, "2026-10-21T09:00:00Z", "routine", MARK),
                         {"verdict": "pass", "line": "🟢 LGTM"})
        only_request = self.pages([comment("@claude review this PR\n🟢 LGTM")])
        self.assertEqual(gate.verdict(only_request, "2026-10-21T09:00:00Z", "routine", MARK)["verdict"], "missing")

    def test_deep_run_comments_never_stand_in_for_the_routine_verdict(self):
        # However the deep review was asked for, its comments carry glyphs
        # into the same thread; without the routine heading none counts.
        for request_by in ("claude[bot]", "maintainer"):
            text = self.pages([
                comment("@claude review this PR — depth pass.", "2026-10-21T09:05:00Z", login=request_by),
                comment("Review done.\n🔴 Blocking — race in the writer", "2026-10-21T09:10:00Z"),
                comment("Deep pass notes\n🟢 LGTM", "2026-10-21T09:12:00Z"),
                comment("# Deep Review — Code Review — claude-code-templates\n🟢 LGTM", "2026-10-21T09:13:00Z"),
            ])
            with self.subTest(request_by=request_by):
                self.assertEqual(gate.verdict(text, "2026-10-21T09:00:00Z", "routine", MARK)["verdict"], "missing")

    def test_a_deep_verdict_without_a_glyph_only_ever_blocks(self):
        text = self.pages([comment("## Deep review\nBlocking — race in the writer")])
        self.assertEqual(gate.verdict(text, "2026-10-21T09:00:00Z", "deep"),
                         {"verdict": "block", "line": "Blocking — race in the writer",
                          "recovered": "no 🔴/🟢 line; a line opening with Blocking"})
        bare = self.pages([comment("## Deep review\nAll clear.\nLGTM")])
        self.assertEqual(gate.verdict(bare, "2026-10-21T09:00:00Z", "deep")["verdict"], "missing")

    def test_the_tiers_never_read_each_others_comments(self):
        text = self.pages([
            comment("## Code Review — claude-code-templates\n🔴 Blocking", "2026-10-21T09:10:00Z"),
            comment("**Claude finished the task**\nThe Code Review — claude-code-templates verdict was 🔴.\n🟢 LGTM",
                    "2026-10-21T09:20:00Z")])
        self.assertEqual(gate.verdict(text, "2026-10-21T09:00:00Z", "routine", MARK)["verdict"], "block")
        self.assertEqual(gate.verdict(text, "2026-10-21T09:00:00Z", "deep")["verdict"], "pass")
        credits = self.pages([comment("## Deep review\n🔴 Blocking — race in the writer")])
        self.assertEqual(gate.verdict(credits, "2026-10-21T09:00:00Z", "deep")["verdict"], "block")
        self.assertEqual(gate.verdict(credits, "2026-10-21T09:00:00Z", "routine", MARK)["verdict"], "missing")


class Decide(unittest.TestCase):
    def test_every_path(self):
        cases = [
            (("skip",), {}, "completed", "success"), (("skip",), {"deep": "pass"}, "completed", "success"),
            (("skip",), {"deep": "block"}, "completed", "failure"),
            (("skip",), {"escalated": True}, "in_progress", None),
            (("skip",), {"escalated": True, "deep": "pass"}, "completed", "success"),
            (("reviewable", "pass"), {}, "completed", "success"),
            (("reviewable", "block"), {}, "completed", "failure"),
            (("reviewable", "missing"), {}, "completed", "failure"),
            (("reviewable", "error"), {"escalated": True}, "completed", "failure"),
            (("reviewable", "pending"), {}, "in_progress", None),
            (("reviewable", "pending"), {"deep": "pass"}, "in_progress", None),
            (("reviewable", "pending"), {"deep": "error"}, "completed", "failure"),
            (("reviewable", "block"), {"deep": "pass"}, "completed", "failure"),
            # A routine block waits for the deep review it asked for, then fails on either verdict.
            (("reviewable", "block"), {"escalated": True}, "in_progress", None),
            (("reviewable", "block"), {"escalated": True, "deep": "pass"}, "completed", "failure"),
            (("reviewable", "block"), {"escalated": True, "deep": "block"}, "completed", "failure"),
            (("reviewable", "pass"), {"escalated": True}, "in_progress", None),
            (("reviewable", "pass"), {"deep": "pass"}, "completed", "success"),
            (("reviewable", "pass"), {"escalated": True, "deep": "pass"}, "completed", "success"),
            (("reviewable", "pass"), {"escalated": True, "deep": "block"}, "completed", "failure"),
            (("reviewable", "pass"), {"escalated": True, "deep": "missing"}, "completed", "failure"),
            (("reviewable", "pass"), {"escalated": True, "deep": "error"}, "completed", "failure")]
        for args, kw, status, conclusion in cases:
            with self.subTest(args=args, kw=kw):
                out = gate.decide(*args, **kw)
                self.assertEqual((out["status"], out["conclusion"]), (status, conclusion))
                self.assertTrue(out["title"] and out["summary"])


class GateState(unittest.TestCase):
    def test_each_workflow_adds_its_facts_and_the_last_one_decides(self):
        start = gate.gate("")
        self.assertEqual((start["status"], start["state"]),
                         ("in_progress", "triage=reviewable;routine=pending;escalated=no;deep=none;routine_by=0.0.0;deep_by=0.0.0"))
        # A deep review started by hand before the routine one finished...
        deep_started = gate.gate(start["state"], escalated=True, deep="none")
        deep_done = gate.gate(deep_started["state"], deep="block")
        self.assertEqual(deep_done["conclusion"], "failure")
        # ...still blocks once the routine review passes afterwards.
        routine_done = gate.gate(deep_done["state"], triage="reviewable", routine="pass")
        self.assertEqual((routine_done["conclusion"], routine_done["state"]),
                         ("failure", "triage=reviewable;routine=pass;escalated=yes;deep=block;routine_by=0.0.0;deep_by=0.0.0"))

    def test_escalation_only_turns_on(self):
        asked = gate.gate("", routine="pass", escalated=True)
        self.assertEqual(asked["status"], "in_progress")
        self.assertEqual(gate.gate(asked["state"], routine="pass")["status"], "in_progress")

    def test_an_older_run_never_replaces_a_newer_runs_facts(self):
        # The deep run that replaced a cancelled one has started...
        held = gate.gate("", escalated=True, deep="none", order="200.1.0")
        # ...when the cancelled run's last step reports its error: ignored.
        late = gate.gate(held["state"], deep="error", order="100.1.1")
        self.assertEqual((late["status"], late["state"]),
                         ("in_progress", "triage=reviewable;routine=pending;escalated=yes;deep=none;"
                                         "routine_by=0.0.0;deep_by=200.1.0"))
        # A later step of the same run, or a re-run attempt, does replace them.
        done = gate.gate(late["state"], deep="pass", order="200.1.1")
        again = gate.gate(done["state"], deep="block", order="200.2.0")
        self.assertEqual(gate.parse_state(again["state"])["deep"], "block")
        # The tiers are stamped apart: a newer deep run leaves routine facts alone.
        routine = gate.gate(again["state"], triage="reviewable", routine="pass", order="150.1.1")
        self.assertEqual(gate.parse_state(routine["state"])["routine"], "pass")

    def test_a_bad_state_or_fact_is_an_error(self):
        for state, facts in [("routine=maybe", {}), ("colour=red", {}), ("routine", {}), ("", {"deep": "pending"}),
                             ("", {"routine": "none"}), ("deep_by=1.2", {}), ("routine_by=x.1.1", {}),
                             ("", {"routine": "pass", "order": "12"}), ("", {"deep": "pass", "order": "1.1.1.1"})]:
            with self.subTest(state=state, facts=facts):
                with self.assertRaises(gate.GateError):
                    gate.gate(state, **facts)


class Upsert(unittest.TestCase):
    SHA = "a" * 40

    def setUp(self):
        # A fake check store. `wipes` stands for another workflow whose stale
        # write lands right after each of the next N PATCHes, putting back the
        # start state.
        # `status_error` stands for a status write that GitHub refuses, and
        # `overwrite` for a newer run's write landing right after the next PATCH.
        # `refuse_description` stands for GitHub refusing any status that carries one.
        self.calls, self.existing, self.wipes, self.status_error, self.overwrite = [], [], 0, None, None
        self.refuse_description = False
        # The commit's statuses as GitHub lists them, and the error its lookup raises instead.
        self.statuses, self.status_lookup_error = [], None
        real, settle = gate._gh, gate.SETTLE_SECONDS

        def fake(path, method="GET", body=None):
            self.calls.append((method, path, body))
            refused = method != "GET" and github_writes.refusal(method, path, body)
            if refused:
                raise gate.GateError("gh api %s %s failed: gh: Validation failed: %s" % (method, path, refused))
            if method == "GET" and "/statuses?" in path:
                if self.status_lookup_error:
                    raise gate.GateError(self.status_lookup_error)
                page = int(re.search(r"[?&]page=(\d+)", path).group(1))
                return self.statuses[(page - 1) * 100:page * 100]
            if "/statuses/" in path:
                if self.status_error:
                    raise gate.GateError(self.status_error)
                if self.refuse_description and "description" in body:
                    raise gate.GateError("gh api POST %s failed: gh: Validation failed (HTTP 422)" % path)
                return {}
            if method == "GET":
                return {"check_runs": self.existing}
            if method == "POST":
                self.existing.append(dict(body, id=1))
                return {}
            run = next(r for r in self.existing if path.endswith("/%d" % r["id"]))
            run["external_id"] = body["external_id"]
            if self.overwrite:
                run["external_id"], self.overwrite = self.overwrite, None
            if self.wipes:
                self.wipes -= 1
                run["external_id"] = ""
            return {}
        self.ready, ready = True, gate._statuses_ready
        gate._gh, gate.SETTLE_SECONDS, gate._statuses_ready = fake, (0, 0), lambda repo, sha: self.ready
        self.addCleanup(setattr, gate, "_statuses_ready", ready)
        self.addCleanup(setattr, gate, "_HAS_STATUS", gate._HAS_STATUS)
        gate._HAS_STATUS = {}
        self.addCleanup(setattr, gate, "_gh", real)
        self.addCleanup(setattr, gate, "SETTLE_SECONDS", settle)

    def patches(self):
        return [body for method, _, body in self.calls if method == "PATCH"]

    def test_first_call_creates_the_check_with_the_start_state(self):
        out = gate.upsert("o/r", self.SHA, "Set up by the routine workflow.")
        self.assertEqual(out["status"], "in_progress")
        [(method, path, body)] = [c for c in self.calls if c[0] != "GET" and "/check-runs" in c[1]]
        self.assertEqual((method, path), ("POST", "repos/o/r/check-runs"))
        self.assertEqual((body["name"], body["head_sha"], body["status"]), ("Review gate", self.SHA, "in_progress"))
        self.assertNotIn("conclusion", body)
        self.assertTrue(body["output"]["summary"].endswith("Set up by the routine workflow."))

    def test_later_calls_update_the_newest_check_from_its_state(self):
        self.existing = [
            {"id": 7, "name": "Review gate", "external_id": "triage=reviewable;routine=pending;escalated=yes;deep=block"},
            {"id": 3, "name": "Review gate", "external_id": ""},
            {"id": 9, "name": "Other check", "external_id": ""}]
        out = gate.upsert("o/r", self.SHA, routine="pass", order="5.1.1")
        [body] = self.patches()
        self.assertIn(("PATCH", "repos/o/r/check-runs/7", body), self.calls)
        self.assertEqual((out["conclusion"], body["conclusion"], body["external_id"]), ("failure", "failure",
                          "triage=reviewable;routine=pass;escalated=yes;deep=block;routine_by=5.1.1;deep_by=0.0.0"))

    def test_a_wiped_write_is_written_again(self):
        self.existing = [{"id": 7, "name": "Review gate", "external_id": ""}]
        self.wipes = 1
        out = gate.upsert("o/r", self.SHA, triage="reviewable", routine="pass", escalated=True, order="5.1.1")
        self.assertEqual(len(self.patches()), 2)
        self.assertEqual((out["status"], self.existing[0]["external_id"]),
                         ("in_progress", "triage=reviewable;routine=pass;escalated=yes;deep=none;"
                                         "routine_by=5.1.1;deep_by=0.0.0"))

    def test_a_write_wiped_every_time_fails_the_step(self):
        self.existing = [{"id": 7, "name": "Review gate", "external_id": ""}]
        self.wipes = 99
        with self.assertRaises(gate.GateError):
            gate.upsert("o/r", self.SHA, deep="pass", order="5.1.1")
        self.assertEqual(len(self.patches()), gate.WRITE_ROUNDS)

    def test_each_write_sets_the_commit_status_first(self):
        # GitHub refuses a description holding a character above U+FFFF, such as
        # the verdict emoji in a passing title.
        rows = [
            ("in progress reads pending", {}, "pending", "Routine review in progress"),
            ("a pass reads success, without its emoji",
             {"triage": "reviewable", "routine": "pass", "order": "5.1.1"}, "success", "Routine review"),
            ("a block reads failure",
             {"triage": "reviewable", "routine": "block", "order": "5.1.1"}, "failure",
             "Blocked by the routine review"),
        ]
        for name, facts, state, description in rows:
            with self.subTest(name):
                self.calls, self.existing = [], []
                gate.upsert("o/r", self.SHA, **facts)
                writes = [(path, body) for method, path, body in self.calls if method != "GET"]
                self.assertEqual(writes[0], ("repos/o/r/statuses/" + self.SHA,
                                             {"state": state, "context": "Review gate",
                                              "description": description}))
                self.assertEqual(writes[1][0], "repos/o/r/check-runs")

    def test_the_last_status_follows_the_check_a_newer_run_left(self):
        self.existing = [{"id": 7, "name": "Review gate", "external_id": ""}]
        self.overwrite = "triage=reviewable;routine=block;escalated=no;deep=none;routine_by=9.1.1;deep_by=0.0.0"
        gate.upsert("o/r", self.SHA, triage="reviewable", routine="pass", order="5.1.1")
        states = [body["state"] for _, path, body in self.calls if "/statuses/" in path]
        self.assertEqual((states[0], states[-1]), ("success", "failure"))

    def test_no_status_until_both_workflows_may_write_one(self):
        self.ready = False
        out = gate.upsert("o/r", self.SHA, triage="reviewable", routine="pass", order="5.1.1")
        self.assertEqual([path for _, path, _ in self.calls if "/statuses/" in path], [])
        self.assertEqual((out["conclusion"], self.existing[0]["conclusion"]), ("success", "success"))

    def test_a_status_an_earlier_ready_run_wrote_follows_a_run_no_longer_ready(self):
        others = [{"context": "CI %d" % i, "state": "success"} for i in range(100)]
        gate_status = {"context": "Review gate", "state": "success"}
        # name, the commit's statuses newest first, whether the status is written, pages read
        rows = [
            ("the gate's status beside another", [others[0], gate_status], True, 1),
            ("99 others and the gate's fill one short page", others[:99] + [gate_status], True, 1),
            ("the gate's status on page 2 after a full page", others + [gate_status], True, 2),
            ("a full page of others ends on an empty page", others, False, 2)]
        for name, statuses, written, pages in rows:
            with self.subTest(name):
                self.calls, self.existing, gate._HAS_STATUS = [], [], {}
                self.ready, self.statuses = False, statuses
                out = gate.upsert("o/r", self.SHA, triage="reviewable", routine="block", order="6.1.1")
                states = [body["state"] for _, path, body in self.calls if "/statuses/" in path]
                lookups = [path for _, path, _ in self.calls if "/statuses?" in path]
                self.assertEqual((out["conclusion"], states[-1:], len(lookups)),
                                 ("failure", ["failure"] if written else [], pages))

    def test_a_failed_status_lookup_leaves_the_status_and_writes_the_check(self):
        # name, the lookup's error, warnings printed across two writes
        rows = [
            ("a job without the statuses permission stays quiet",
             "gh api GET statuses failed: Resource not accessible by integration (HTTP 403)", 0),
            ("any other failure warns once", "gh api GET statuses failed: Server Error (HTTP 500)", 1)]
        for name, error, warnings in rows:
            with self.subTest(name):
                self.calls, self.existing, gate._HAS_STATUS = [], [], {}
                self.ready, self.status_lookup_error = False, error
                printed = io.StringIO()
                with contextlib.redirect_stderr(printed):
                    gate.upsert("o/r", self.SHA, "Set up by the routine workflow.")
                    out = gate.upsert("o/r", self.SHA, triage="reviewable", routine="pass", order="5.1.1")
                self.assertEqual([path for _, path, _ in self.calls if "/statuses/" in path], [])
                self.assertEqual(out["conclusion"], "success")
                self.assertEqual(printed.getvalue().count("Review gate status is left as it is"), warnings)

    def test_the_workflows_read_decides_whether_statuses_are_written(self):
        granted, missing = "    permissions:\n      statuses: write\n", "      # statuses: write\n"
        both = {"review": granted, "claude": granted}
        into_release = [{"head": {"sha": self.SHA}, "base": {"ref": "release/v2"}}]
        # name, each branch's workflows, the open pull requests, statuses written
        rows = [
            ("both workflows grant it", {"main": both}, [], True),
            ("one workflow lacks it", {"main": {"review": granted, "claude": missing}}, [], False),
            ("a workflow missing on a branch", {"main": {"review": granted, "claude": None}}, [], False),
            ("a pull request's base still runs the routine review without it",
             {"main": both, "release/v2": {"review": missing, "claude": granted}}, into_release, False),
            ("a pull request's base that grants it too", {"main": both, "release/v2": both}, into_release, True),
            ("a base found only on the second page of open pull requests is read",
             {"main": both, "release/v2": {"review": missing, "claude": granted}},
             [{"head": {"sha": "1" * 40}, "base": {"ref": "main"}}] * 100 + into_release, False),
            ("a pull request whose head is another commit is not read",
             {"main": both}, [dict(into_release[0], head={"sha": "0" * 40})], True),
        ]
        self.addCleanup(setattr, gate, "_READY", {})
        for name, branches, pulls, expected in rows:
            with self.subTest(name):
                def fake(path, method="GET", body=None):
                    if path == "repos/o/r":
                        return {"default_branch": "main"}
                    if path.startswith("repos/o/r/pulls?state=open&per_page=100&page="):
                        page = int(path.rsplit("=", 1)[1])
                        return pulls[(page - 1) * 100:page * 100]
                    branch = path.split("?ref=")[1].replace("%2F", "/")
                    text = branches[branch]["review" if "claude-code-review" in path else "claude"]
                    if text is None:
                        raise gate.GateError("gh api GET failed: Not Found (HTTP 404)")
                    return {"content": base64.b64encode(text.encode("utf-8")).decode("ascii")}
                gate._gh, gate._READY = fake, {}
                self.assertIs(READY_CHECK("o/r", self.SHA), expected)

    def test_a_failing_workflows_read_is_retried_then_fails_the_gate(self):
        granted = base64.b64encode(b"    permissions:\n      statuses: write\n").decode("ascii")
        # name, how many reads fail before the lookup answers
        rows = [("one failed read, then an answer", 1), ("every read fails", 99)]
        self.addCleanup(setattr, gate, "_READY", {})
        self.addCleanup(setattr, gate, "LOOKUP_RETRY_SECONDS", gate.LOOKUP_RETRY_SECONDS)
        gate.LOOKUP_RETRY_SECONDS = (0, 0)
        for name, failures in rows:
            with self.subTest(name):
                left = [failures]

                def fake(path, method="GET", body=None):
                    if path == "repos/o/r":
                        return {"default_branch": "main"}
                    if path.startswith("repos/o/r/pulls?"):
                        return []
                    if left[0] > 0:
                        left[0] -= 1
                        raise gate.GateError("gh api GET failed: Server Error (HTTP 502)")
                    return {"content": granted}
                gate._gh, gate._READY = fake, {}
                if failures == 1:
                    self.assertIs(READY_CHECK("o/r", self.SHA), True)
                    continue
                with self.assertRaises(gate.GateError):
                    READY_CHECK("o/r", self.SHA)
                self.assertNotIn(("o/r", self.SHA), gate._READY)

    def test_a_job_without_the_status_permission_still_writes_the_check(self):
        self.status_error = "gh api POST failed: Resource not accessible by integration (HTTP 403)"
        warning = io.StringIO()
        with contextlib.redirect_stderr(warning):
            out = gate.upsert("o/r", self.SHA, triage="reviewable", routine="pass", order="5.1.1")
        self.assertEqual((out["conclusion"], self.existing[0]["conclusion"]), ("success", "success"))
        self.assertIn("lacks statuses: write", warning.getvalue())

    def test_a_refused_description_still_moves_the_status_with_the_verdict(self):
        # The pending status took, the passing one is refused: without the
        # retry, the newest status would stay pending and the merge blocked.
        gate.upsert("o/r", self.SHA, "Set up.")
        self.refuse_description = True
        with contextlib.redirect_stderr(io.StringIO()):
            out = gate.upsert("o/r", self.SHA, triage="reviewable", routine="pass", order="5.1.1")
        statuses = [body for method, path, body in self.calls if "/statuses/" in path]
        self.assertEqual((out["conclusion"], statuses[-1]), ("success", {"state": "success", "context": "Review gate"}))

    def test_any_other_status_failure_still_writes_the_check_then_fails(self):
        # A refused status must not keep the verdict off the check, or a gate
        # whose status writes fail could never pass, its own repair included.
        self.status_error = "gh api POST failed: API rate limit exceeded (HTTP 403)"
        self.existing = [{"id": 7, "name": "Review gate", "external_id": ""}]
        with self.assertRaises(gate.GateError), contextlib.redirect_stderr(io.StringIO()):
            gate.upsert("o/r", self.SHA, triage="reviewable", routine="pass", order="5.1.1")
        [patch] = self.patches()
        self.assertEqual(patch["conclusion"], "success")

    def test_a_newer_runs_facts_count_as_held(self):
        self.existing = [{"id": 7, "name": "Review gate", "external_id": "routine=block;routine_by=9.1.1"}]
        out = gate.upsert("o/r", self.SHA, routine="pass", order="5.1.1")
        self.assertEqual((out["conclusion"], len(self.patches())), ("failure", 1))

    def test_tier_facts_need_an_order(self):
        for facts in [{"routine": "pass"}, {"triage": "skip"}, {"deep": "none", "escalated": True}]:
            with self.subTest(facts=facts):
                with self.assertRaises(gate.GateError):
                    gate.upsert("o/r", self.SHA, **facts)
        self.assertEqual(self.calls, [])

    def test_bad_repo_or_sha_is_refused_before_any_call(self):
        for repo, sha in [("o/r/../x", self.SHA), ("o/r", "HEAD"), ("o/r", self.SHA[:39])]:
            with self.subTest(repo=repo, sha=sha):
                with self.assertRaises(gate.GateError):
                    gate.upsert(repo, sha)
        self.assertEqual(self.calls, [])


class Settings(unittest.TestCase):
    def test_defaults_and_overrides(self):
        self.assertEqual(gate.settings(""), gate.DEFAULTS)
        text = "checks: two  # both checks\nroutine:\n  model: claude-opus-5-5\n  max_turns: 80\nfallback:\n  effort: \"medium\"\n"
        got = gate.settings(text)
        self.assertEqual((got["checks"], got["routine.model"], got["routine.max_turns"], got["fallback.effort"]),
                         ("two", "claude-opus-5-5", "80", "medium"))
        self.assertEqual(got["deep.model"], gate.DEFAULTS["deep.model"])

    def test_the_shipped_file_holds_the_defaults(self):
        # Every value but this repo's own paths and checks.
        with open(os.path.join(ROOT, ".github", "review-gate.yml"), encoding="utf-8") as fh:
            got = gate.settings(fh.read())
        own = {"triage.always_review": "", "prescreen.dir": "", "escalate.paths": ""}
        self.assertEqual({**got, **own}, gate.DEFAULTS)

    def test_bad_settings_are_errors(self):
        for text in ["checks: three", "routine:\n  model: Bad Model", "routine:\n  effort: huge", "routine:\n  max_turns: 0",
                     "deep:\n  colour: red", "  model: x", "model claude", "checks:", "checks:  # one",
                     "colour:", "colour:\n  model: x",
                     "runner: self hosted", "runner: a,,b", "runner: $(id)", "routine:\n  fallback_effort: huge",
                     "prescreen:\n  dir: /etc", "prescreen:\n  dir: ../x", "prescreen:\n  dir: a/../b",
                     "prescreen:\n  dir: a b", "prescreen:\n  dir: -x", "prescreen:\n  dir: -", "escalate:\n  paths: a b", "escalate:\n  paths: $x",
                     "escalate:\n  patterns: (unclosed", "reviewer:\n  allowed_tools: Bash(rm -rf $HOME)",
                     "reviewer:\n  allowed_tools: Bash(a \"b\")", "reviewer:\n  allowed_tools: Write",
                     "reviewer:\n  allowed_tools: Bash(a), Edit", "reviewer:\n  allowed_tools: Bash(a(b))",
                     "escalate:\n  auto: yes", "escalate:\n  auto:", "escalate:\n  auto: OFF",
                     "prescreen:\n  attribution: true", "prescreen:\n  attribution: off now"]:
            with self.subTest(text=text):
                with self.assertRaises(gate.GateError):
                    gate.settings(text)

    def test_a_tier_backup_follows_the_shared_one_unless_set(self):
        got = gate.settings("fallback:\n  model: claude-opus-5-1\n  effort: medium\ndeep:\n  fallback_effort: max\n")
        self.assertEqual((got["routine.fallback_model"], got["routine.fallback_effort"]),
                         ("claude-opus-5-1", "medium"))
        self.assertEqual((got["deep.fallback_model"], got["deep.fallback_effort"]), ("claude-opus-5-1", "max"))

    def test_extension_settings_take_valid_values(self):
        text = ("runner: self-hosted, linux\nprescreen:\n  dir: .github/review-prescreen\n"
                "escalate:\n  paths: migrations/, src/**/auth*.py\n  patterns: \\b(eval|exec)\\(\n"
                "reviewer:\n  allowed_tools: Bash(npm run lint *), Read, Grep\n")
        got = gate.settings(text)
        self.assertEqual((got["runner"], got["prescreen.dir"], got["escalate.paths"], got["escalate.patterns"],
                          got["reviewer.allowed_tools"]),
                         ("self-hosted, linux", ".github/review-prescreen", "migrations/, src/**/auth*.py",
                          "\\b(eval|exec)\\(", "Bash(npm run lint *), Read, Grep"))
        self.assertEqual(gate.settings("prescreen:\n  dir:\n")["prescreen.dir"], "")

    def test_the_switches_are_on_unless_turned_off(self):
        self.assertEqual((gate.DEFAULTS["escalate.auto"], gate.DEFAULTS["prescreen.attribution"]), ("on", "on"))
        got = gate.settings("prescreen:\n  attribution: off\nescalate:\n  auto: off  # by hand only\n")
        self.assertEqual((got["escalate.auto"], got["prescreen.attribution"]), ("off", "off"))
        lines = gate.run(["settings", "--file", os.devnull])
        self.assertEqual((lines["escalate.auto"], lines["prescreen.attribution"]), ("on", "on"))


class Escalate(unittest.TestCase):
    VALUES = dict(gate.DEFAULTS, **{"escalate.paths": "migrations/, src/*/auth.py",
                                    "escalate.patterns": r"\beval\("})

    def test_paths_match_globs_and_folders_in_any_case(self):
        got = gate.escalate(["Migrations/001.sql", "src/api/AUTH.py", "src/auth.py", "docs/migrations.md"], [],
                            self.VALUES)
        self.assertEqual(got, {"escalate": True, "paths": ["Migrations/001.sql", "src/api/AUTH.py"], "lines": []})

    def test_nothing_matches_while_auto_escalation_is_off(self):
        values = dict(self.VALUES, **{"escalate.auto": "off"})
        got = gate.escalate(["migrations/001.sql"], ["y = eval(s)"], values)
        self.assertEqual(got, {"escalate": False, "paths": [], "lines": []})

    def test_added_lines_match_the_pattern(self):
        got = gate.escalate(["a.py"], ["x = 1", "y = eval(s)", "evaluate(s)"], self.VALUES)
        self.assertEqual(got, {"escalate": True, "paths": [], "lines": ["y = eval(s)"]})

    def test_added_lines_come_from_the_hunks_only(self):
        diff = ("@@ -0,0 +1 @@\n+head\n--- a/.bindwright/pristine.json\n+++ b/.bindwright/pristine.json\n"
                "@@ -1 +1 @@\n-x\n+y = eval(s)\n@@ -9 +9 @@\n-x\n+y = eval(s)\n--- a/a.c\n+++ b/a.c\n"
                "@@ -1,3 +1,4 @@\n ctx\n-old\n++i; eval(s);\n++++ b/x\n\\ No newline at end of file\n ctx\n"
                "diff --git a/b.c b/b.c\nnew file mode 100644\n--- /dev/null\n+++ b/b.c\n@@ -0,0 +1 @@\n+only\n")
        self.assertEqual(gate.added_lines(diff), ["head", "+i; eval(s);", "+++ b/x", "only"])
        self.assertEqual(gate.added_lines(diff, ["b/" + gate.BIND_RECORD])[:3], ["head"] + ["y = eval(s)"] * 2)

    def test_one_pair_of_outer_quotes_is_stripped_never_more(self):
        self.assertEqual(gate.settings("escalate:\n  patterns: '(?:\\\\.|[^'])*'\n")["escalate.patterns"],
                         "(?:\\\\.|[^'])*")
        self.assertEqual(gate.settings("escalate:\n  patterns: =\"\n")["escalate.patterns"], '="')
        self.assertEqual(gate.settings("escalate:\n  patterns: \"'x'\"\n")["escalate.patterns"], "'x'")
        for text in ("escalate:\n  patterns: \"a#b\"\n", "escalate:\n  patterns: 'x\n"):
            with self.subTest(text=text):
                with self.assertRaises(gate.GateError):
                    gate.settings(text)

    def test_command_keeps_a_carriage_return_inside_an_added_line(self):
        with tempfile.TemporaryDirectory() as d:
            files, diff, conf = (os.path.join(d, n) for n in ("files.txt", "pr.diff", "gate.yml"))
            for path, text in ((files, "a.py\n"), (diff, "--- /dev/null\n+++ b/a.py\n@@ -0,0 +1,2 @@\n+foo\reval(x)\n+bar\n"),
                               (conf, "escalate:\n  patterns: eval\n")):
                with open(path, "w", encoding="utf-8", newline="") as fh:
                    fh.write(text)
            r = subprocess.run([sys.executable, SCRIPT, "escalate", files, diff, "--file", conf], capture_output=True)
        self.assertEqual((r.returncode, json.loads(r.stdout)["lines"]), (0, ["foo\reval(x)"]))

    def test_a_crlf_ending_does_not_dodge_an_anchored_pattern(self):
        diff = "--- a/a.py\n+++ b/a.py\n@@ -0,0 +1,2 @@\n+eval(x)\r\n+a\rb\r\n"
        self.assertEqual(gate.added_lines(diff), ["eval(x)", "a\rb"])
        values = dict(gate.DEFAULTS, **{"escalate.patterns": r"eval\(x\)$"})
        self.assertTrue(gate.escalate(["a.py"], gate.added_lines(diff), values)["escalate"])

    def test_nothing_set_never_escalates(self):
        self.assertEqual(gate.escalate(["migrations/1.sql"], ["eval(x)"], gate.DEFAULTS),
                         {"escalate": False, "paths": [], "lines": []})

    def test_command_reads_the_diff_and_names_what_matched(self):
        with tempfile.TemporaryDirectory() as d:
            files, diff, conf = (os.path.join(d, n) for n in ("files.txt", "pr.diff", "gate.yml"))
            for path, text in ((files, "migrations/1.sql\nREADME.md\n"),
                               (diff, "--- a/a.py\n+++ b/a.py\n@@ -1,2 +1,2 @@\n+y = eval(s)\n-z = eval(t)\n x = eval(u)\n"),
                               (conf, "escalate:\n  paths: migrations/\n  patterns: eval\n")):
                with open(path, "w", encoding="utf-8", newline="") as fh:
                    fh.write(text)
            r = subprocess.run([sys.executable, SCRIPT, "escalate", files, diff, "--file", conf], capture_output=True)
        self.assertEqual((r.returncode, json.loads(r.stdout)),
                         (0, {"escalate": True, "paths": ["migrations/1.sql"], "lines": ["y = eval(s)"]}))


class Command(unittest.TestCase):
    def run_cli(self, *args, stdin=""):
        r = subprocess.run([sys.executable, SCRIPT, *args], input=stdin.encode("utf-8"), capture_output=True)
        return r.returncode, r.stdout.decode("utf-8").strip()

    def test_verdict_reads_utf8_whatever_the_locale(self):
        stdin = json.dumps([comment("## Code Review — claude-code-templates\n🟢 LGTM")], ensure_ascii=False)
        code, out = self.run_cli("verdict", "--since", "2026-10-21T09:00:00Z", "--tier", "routine", "--marker", MARK,
                                 stdin=stdin)
        self.assertEqual((code, json.loads(out)), (0, {"verdict": "pass", "line": "🟢 LGTM"}))

    def test_commands_print_one_line(self):
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as fh:
            fh.write("README.md\nengine/bind.js\n")
        try:
            self.assertEqual(self.run_cli("triage", fh.name), (0, '{"review": true}'))
        finally:
            os.remove(fh.name)
        code, out = self.run_cli("gate", "--state", "", "--routine", "pass", "--escalated")
        self.assertEqual((code, json.loads(out)["state"]), (0, "triage=reviewable;routine=pass;escalated=yes;deep=none;routine_by=0.0.0;deep_by=0.0.0"))
        code, out = self.run_cli("settings", "--file", os.path.join(ROOT, "no-such-file.yml"))
        self.assertEqual(code, 0)
        self.assertIn("routine_model=claude-fable-5-2", out.splitlines())

    def test_bad_arguments_are_refused(self):
        for args in [("gate", "--triage", "skip"), ("gate", "--state", "", "--triage", "maybe"),
                     ("gate", "--state", "", "--routine", "ok"), ("gate", "--state", "deep=later"),
                     ("verdict", "--since", "x", "--tier", "routine"),
                     ("verdict", "--since", "x", "--tier", "deep", "--marker", "y"), ("verdict", "--tier", "deep"),
                     ("nonsense",)]:
            with self.subTest(args=args):
                code, out = self.run_cli(*args)
                self.assertEqual(code, 1)
                self.assertIn("error", json.loads(out))


# A stand-in for the gh CLI, run as a script.
FAKE_GH = os.path.join(ROOT, "tools", "fake_gh.py")

SETUP = os.path.join(ROOT, ".github", "scripts", "setup-review-gate.sh")
SWEEP = os.path.join(ROOT, ".github", "scripts", "set-review-tokens.sh")
WRITES = (["label", "create"], ["secret", "set"], ["variable", "set"])


def fresh_repo(**changes):
    state = {
        "name": "acme/game", "repo": {"permissions": {"admin": True}, "default_branch": "main",
                 "owner": {"type": "User"}, "allow_merge_commit": True,
                 "allow_squash_merge": True, "allow_rebase_merge": True, "delete_branch_on_merge": False},
        "branches": ["main", "develop"], "labels": [], "secrets": [], "rulesets": [],
    }
    state.update(changes)
    return state


def old_ruleset(rid=7, include="refs/heads/main"):
    """A ruleset from the two-check setup, with an admin bypass."""
    return {
        "id": rid, "name": "protect", "target": "branch", "enforcement": "active",
        "source_type": "Repository", "conditions": {"ref_name": {"include": [include], "exclude": []}},
        "bypass_actors": [{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}],
        "rules": [{"type": "non_fast_forward"}, {"type": "required_status_checks", "parameters": {
            "strict_required_status_checks_policy": False, "required_status_checks": [
                {"context": "Evaluate review outcome", "integration_id": 15368},
                {"context": "Claude On-Demand", "integration_id": 15368},
                {"context": "Lint"}]}}],
    }


def pull_request_rule(methods):
    """A pull_request rule as GitHub returns it: it never stores one without every required parameter."""
    return {"type": "pull_request", "parameters": {
        "required_approving_review_count": 0, "dismiss_stale_reviews_on_push": False,
        "require_code_owner_review": False, "require_last_push_approval": False,
        "required_review_thread_resolution": False, "allowed_merge_methods": methods}}


def tool(name):
    from shutil import which
    return which(name)


@unittest.skipUnless(tool("bash") and tool("jq"), "needs bash and jq")
class SetupScript(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.state = os.path.join(self.dir, "state.json")
        self.log = os.path.join(self.dir, "log.jsonl")
        stub = FAKE_GH
        gh = os.path.join(self.dir, "gh")
        with open(gh, "w", newline="\n") as f:
            f.write('#!/usr/bin/env bash\nexec "%s" "%s" "$@"\n'
                    % (sys.executable.replace("\\", "/"), stub.replace("\\", "/")))
        os.chmod(gh, 0o755)

    def save_answers(self, advanced):
        path = os.path.join(self.dir, ".bindwright", "project.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if advanced is None:
            return os.path.exists(path) and os.remove(path)
        with open(path, "w") as f:
            json.dump({"advanced": advanced}, f, indent=2)

    def run_setup(self, state, *args, script=SETUP, stdin=None, in_claude_code=False, guard_settings=None,
                  guard_mode=None):
        with open(self.state, "w") as f:
            json.dump(state, f)
        open(self.log, "w").close()
        # A Claude config folder of the test's own, so this computer's usage guard settings stay out of the runs.
        config = os.path.join(self.dir, "config")
        settings = os.path.join(config, "mods-data", "usage-guard", "settings.json")
        if guard_settings is None and os.path.exists(settings):
            os.remove(settings)
        if guard_settings is not None:
            os.makedirs(os.path.dirname(settings), exist_ok=True)
            with open(settings, "w", newline="") as f:
                f.write(guard_settings)
            if guard_mode is not None:
                os.chmod(settings, guard_mode)
        env = dict(os.environ, FAKE_GH_STATE=self.state, FAKE_GH_LOG=self.log,
                   CLAUDE_CONFIG_DIR=config.replace("\\", "/"),
                   FAKE_GH_TOOLS=os.path.join(ROOT, "tools"), PATH=self.dir + os.pathsep + os.environ["PATH"])
        # These tests may run inside a Claude Code session, which the token script refuses.
        env.pop("CLAUDECODE", None)
        if in_claude_code:
            env["CLAUDECODE"] = "1"
        repo = ["--repo", "acme/game"] if script == SETUP else []
        # The full path: on Windows a bare "bash" can start WSL's instead.
        # From the temp folder, so this repo's own saved answers stay out of the runs.
        run = subprocess.run([tool("bash"), script, *repo, *args], env=env, input=stdin or "",
                             capture_output=True, text=True, cwd=self.dir)
        with open(self.state) as f:
            after = json.load(f)
        with open(self.log) as f:
            calls = [json.loads(line) for line in f]
        return run, after, calls

    def writes(self, calls):
        return [c for c in calls if "-X" in c or c[:2] in WRITES]

    def checks(self, ruleset):
        rule = next(r for r in ruleset["rules"] if r["type"] == "required_status_checks")
        return [c["context"] for c in rule["parameters"]["required_status_checks"]]

    def test_check_mode_reports_every_gap_and_changes_nothing(self):
        run, after, calls = self.run_setup(fresh_repo(), "--check")
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        for gap in ("label needs-deep-review", "merge settings", "secret CLAUDE_CODE_OAUTH_TOKEN",
                    "ruleset on main: no active ruleset", "ruleset on develop: no active ruleset"):
            self.assertIn("MISSING  " + gap, run.stdout)
        self.assertIn("5 missing.", run.stdout)
        self.assertEqual(self.writes(calls), [])
        self.assertEqual(after, fresh_repo())

    def test_setup_brings_a_fresh_repo_to_a_clean_check(self):
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"])
        run, after, _ = self.run_setup(state, "--require", "Mod tests")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(after["labels"], ["needs-deep-review"])
        repo = after["repo"]
        self.assertEqual([repo["allow_merge_commit"], repo["allow_squash_merge"],
                          repo["allow_rebase_merge"], repo["delete_branch_on_merge"]],
                         [True, False, False, True])
        self.assertEqual(sorted(r["name"] for r in after["rulesets"]),
                         ["develop-protection", "main-protection"])
        for ruleset in after["rulesets"]:
            self.assertEqual(ruleset["bypass_actors"], [])
            self.assertEqual(self.checks(ruleset), ["Review gate", "Mod tests"])
            rule = ruleset["rules"][-1]["parameters"]["required_status_checks"][0]
            self.assertEqual(rule["integration_id"], 15368)
        run, _, calls = self.run_setup(after, "--check", "--require", "Mod tests")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("All set.", run.stdout)
        self.assertEqual(self.writes(calls), [])

    def test_setup_repairs_an_old_ruleset_and_keeps_its_own_checks(self):
        extra = dict(old_ruleset(rid=8, include="~DEFAULT_BRANCH"), name="extra",
                     rules=[{"type": "required_linear_history"}])
        state = fresh_repo(rulesets=[extra, old_ruleset()], branches=["main"])
        run, after, _ = self.run_setup(state, "--check")
        self.assertIn('MISSING  ruleset on main: drop required check "Claude On-Demand"',
                      run.stdout)
        self.assertIn("MISSING  ruleset on main: no bypass actors (has 2)", run.stdout)
        run, after, _ = self.run_setup(state)
        self.assertIn("set up   ruleset on main", run.stdout)
        extra_after, main = after["rulesets"]
        self.assertEqual(self.checks(main), ["Evaluate review outcome", "Lint", "Review gate"])
        self.assertIn("deletion", [r["type"] for r in main["rules"]])
        self.assertEqual(extra_after["rules"], [{"type": "required_linear_history"}])
        self.assertEqual(extra_after["bypass_actors"] + main["bypass_actors"], [])

    def test_each_branch_allows_the_merge_methods_its_prs_need(self):
        # Release, hotfix and cascade PRs take merge commits; work PRs take the style.
        rows = [
            ("squash saved, gitflow", ("gitflow", "squash"), [], ["main", "develop"],
             [True, True, False], {"main": ["merge"], "develop": ["merge", "squash"]}),
            ("flag over saved, gitflow", ("gitflow", "squash"), ["--merge-style", "rebase"],
             ["main", "develop"], [True, False, True], {"main": ["merge"], "develop": ["merge", "rebase"]}),
            ("rebase saved, trunk with a leftover develop", ("trunk", "rebase"), ["--branch", "main"],
             ["main", "develop"], [False, False, True], {"main": ["rebase"]}),
            ("gitflow saved, develop missing on GitHub", ("gitflow", "merge"), [], ["main"],
             [True, False, False], {"main": ["merge"], "develop": ["merge"]}),
            ("no answers, a develop branch", None, [], ["main", "develop"],
             [True, False, False], {"main": ["merge"], "develop": ["merge"]}),
            ("no answers, no develop branch", None, ["--merge-style", "squash"], ["main"],
             [False, True, False], {"main": ["squash"]})]
        for name, saved, args, branches, flags, methods in rows:
            with self.subTest(name):
                self.save_answers(saved and {"branching": saved[0], "mergeStyle": saved[1]})
                state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=branches)
                run, after, _ = self.run_setup(state, *args)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                repo = after["repo"]
                self.assertEqual([repo["allow_merge_commit"], repo["allow_squash_merge"],
                                  repo["allow_rebase_merge"]], flags)
                allowed = {r["name"].split("-")[0]: next(
                    rule["parameters"]["allowed_merge_methods"] for rule in r["rules"]
                    if rule["type"] == "pull_request") for r in after["rulesets"]}
                self.assertEqual(allowed, methods)
                run, _, _ = self.run_setup(after, "--check", *args)
                self.assertIn("All set.", run.stdout)

    def test_a_branch_read_or_create_github_refuses_stops_before_any_ruleset(self):
        self.save_answers({"branching": "gitflow", "mergeStyle": "merge"})
        for path, said in (("repos/acme/game/branches/develop", "cannot read whether"),
                           ("repos/acme/game/git/refs", "cannot create develop")):
            with self.subTest(path):
                state = dict(fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=["main"]), forbidden=[path])
                run, after, _ = self.run_setup(state)
                self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
                self.assertIn(said, run.stdout + run.stderr)
                self.assertEqual((after["branches"], after["rulesets"]), (["main"], []))

    def test_python_and_node_read_the_saved_answers_alike(self):
        # Main takes the saved style alone under trunk; with no answer, develop makes it gitflow.
        answer = {"branching": "trunk", "mergeStyle": "squash"}
        rows = [
            ("a name outside advanced", json.dumps({"mergeStyle": "rebase", "advanced": answer}, indent=2), ["squash"]),
            ("a byte order mark on one line", "\ufeff" + json.dumps({"advanced": answer}), ["squash"]),
            ("a top level that is not an object", json.dumps([{"advanced": answer}]), ["merge"]),
            ("an advanced that is not an object", json.dumps({"advanced": "squash"}), ["merge"]),
            ("a byte that is not UTF-8", '{"name": "Caf\udce9", "advanced": {}}', None),
            ("NaN, which JSON does not allow", '{"advanced": {}, "x": NaN}', None),
        ]
        os.makedirs(saved := os.path.join(self.dir, ".bindwright"))
        for node in (False, True):
            for name in ("python3", "python", "py") if node else ():  # each refuses to start, as a stub does
                with open(os.path.join(self.dir, name), "w", newline="\n") as f:
                    f.write("#!/bin/sh\nexit 1\n")
                os.chmod(f.name, 0o755)
            for name, text, main in rows:
                with self.subTest(name, node=node):
                    with open(saved + "/project.json", "w", encoding="utf-8", errors="surrogateescape") as f:
                        f.write(text)
                    state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=["main", "develop"])
                    run, after, _ = self.run_setup(state, "--branch", "main")
                    methods = [r["parameters"]["allowed_merge_methods"] for ruleset in after["rulesets"]
                               for r in ruleset["rules"] if r["type"] == "pull_request"]
                    self.assertEqual((run.returncode, "could not be read as JSON" in run.stderr, methods),
                                     (2, True, []) if main is None else (0, False, [main]), run.stderr)

    def test_a_missing_long_lived_branch_is_reported_unless_a_plain_run_cuts_develop_from_main(self):
        self.save_answers({"branching": "gitflow", "mergeStyle": "merge"})
        for default, branches, args, line in (
                ("develop", ["main", "develop"], ["--check"], "MISSING  ruleset on main: no active ruleset"),
                ("develop", ["develop"], [], "MISSING  branch main: not on GitHub, and gitflow never cuts"),
                ("main", ["main"], ["--check"], "MISSING  branch develop: not on GitHub; run this without"),
                ("main", ["main"], ["--branch", "main"], "run this without --check or --branch to create it"),
                ("master", ["master"], [], "and gitflow cuts it only from main, not master")):
            state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=branches)
            state["repo"]["default_branch"] = default
            run, after, _ = self.run_setup(state, *args)
            self.assertEqual((line in run.stdout, after["branches"]), (True, branches), run.stdout)

    def test_a_ruleset_allowing_other_merge_methods_is_reported_and_repaired(self):
        ruleset = old_ruleset()
        ruleset["bypass_actors"] = []
        ruleset["rules"][1]["parameters"]["required_status_checks"] = [
            {"context": "Review gate", "integration_id": 15368}]
        ruleset["rules"] += [{"type": "deletion"}, pull_request_rule(["squash"])]
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], rulesets=[ruleset],
                           branches=["main"])
        run, _, _ = self.run_setup(state, "--check")
        self.assertIn("MISSING  ruleset on main: merge methods: merge only"
                      " (a pull_request rule allows squash)", run.stdout)
        run, after, _ = self.run_setup(state)
        self.assertIn("set up   ruleset on main", run.stdout)
        rule = next(r for r in after["rulesets"][0]["rules"] if r["type"] == "pull_request")
        self.assertEqual(rule, pull_request_rule(["merge"]))

    def test_a_ruleset_covering_both_branches_settles_on_their_combined_methods(self):
        ruleset = old_ruleset()
        ruleset["conditions"]["ref_name"]["include"] = ["refs/heads/main", "refs/heads/develop"]
        ruleset["rules"] += [pull_request_rule(["squash"])]
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], rulesets=[ruleset])
        # A run for main alone must not narrow develop's PRs through the shared rule.
        for branches in ([], ["--branch", "main"]):
            with self.subTest(branches=branches):
                run, after, _ = self.run_setup(state, "--merge-style", "squash", *branches)
                self.assertIn("All set.", run.stdout)
                rule = next(r for r in after["rulesets"][0]["rules"] if r["type"] == "pull_request")
                self.assertEqual(rule["parameters"]["allowed_merge_methods"], ["merge", "squash"])
                run, _, calls = self.run_setup(after, "--check", "--merge-style", "squash",
                                               *branches)
                self.assertIn("All set.", run.stdout)
                self.assertEqual(self.writes(calls), [])

    def test_checks_two_keeps_the_old_deep_check(self):
        ruleset = old_ruleset()
        ruleset["rules"][1]["parameters"]["required_status_checks"].append(
            {"context": "Review gate", "integration_id": 15368})
        ruleset["rules"] += [{"type": "deletion"}, pull_request_rule(["merge"])]
        ruleset["bypass_actors"] = []
        state = fresh_repo(rulesets=[ruleset], branches=["main"], gate_yml="checks: two\n")
        run, _, _ = self.run_setup(state, "--check")
        self.assertIn("ok       ruleset on main", run.stdout)
        run, _, _ = self.run_setup(dict(state, gate_yml="checks: one  # one check\n"), "--check")
        self.assertIn('drop required check "Claude On-Demand"', run.stdout)

    def test_rulesets_wait_until_the_default_branch_holds_the_gate(self):
        ruleset = old_ruleset(include="refs/heads/develop")
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], rulesets=[ruleset], gate_script="absent")
        run, after, _ = self.run_setup(state)
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        for branch in ("main", "develop"):
            self.assertIn("MISSING  ruleset on %s: waits until main holds the gate's files" % branch,
                          run.stdout)
        self.assertEqual(after["rulesets"], [ruleset])
        self.assertEqual(after["labels"], ["needs-deep-review"])

    def test_a_ruleset_requiring_the_gate_before_it_lands_is_named(self):
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=["main"])
        _, protected, _ = self.run_setup(state)
        run, after, calls = self.run_setup(dict(protected, gate_script="absent"))
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn('MISSING  ruleset on main requires "Review gate" before main holds', run.stdout)
        self.assertEqual(after["rulesets"], protected["rulesets"])
        self.assertFalse([c for c in calls if "rulesets" in " ".join(c) and "-X" in c])

    def test_a_failed_read_of_the_gate_script_stops_without_changes(self):
        run, after, calls = self.run_setup(fresh_repo(gate_script="forbidden"))
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn("cannot read whether main holds .github/scripts/review_gate.py", run.stderr)
        self.assertEqual(self.writes(calls), [])
        self.assertEqual(after, fresh_repo(gate_script="forbidden"))

    def test_a_missing_token_without_a_terminal_is_reported_not_prompted(self):
        run, after, calls = self.run_setup(fresh_repo())
        self.assertEqual(run.returncode, 1)
        self.assertIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN", run.stdout)
        self.assertEqual(after["secrets"], [])
        self.assertFalse([c for c in calls if c[:2] == ["secret", "set"]])

    def test_accounts_past_the_first_are_checked_up_to_the_count_asked(self):
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN_2",
                                    "CLAUDE_CODE_OAUTH_TOKEN_5"])
        run, _, _ = self.run_setup(state, "--check", "--accounts", "3")
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_2 (account 2)", run.stdout)
        self.assertIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN_3 (account 3", run.stdout)
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN_4", run.stdout)
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_5 (account 5)", run.stdout)
        run, _, _ = self.run_setup(state, "--check")
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN_3", run.stdout)
        run, _, _ = self.run_setup(state, "--check", "--accounts", "6")
        self.assertEqual(run.returncode, 2)

    def test_the_sweep_sets_every_account_in_every_repository_with_the_review(self):
        state = fresh_repo(owned=["acme/game", "acme/site", "acme/notes"],
                           with_workflow=["acme/game", "acme/site"])
        run, after, calls = self.run_setup(state, "--accounts", "2", script=SWEEP,
                                           stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\nsk-ant-oat01-bbbbbbbbbbbbbbbbbbbb\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(sorted(after["written"]), [
            ["acme/game", "CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa"],
            ["acme/game", "CLAUDE_CODE_OAUTH_TOKEN_2", "sk-ant-oat01-bbbbbbbbbbbbbbbbbbbb"],
            ["acme/site", "CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa"],
            ["acme/site", "CLAUDE_CODE_OAUTH_TOKEN_2", "sk-ant-oat01-bbbbbbbbbbbbbbbbbbbb"]])
        self.assertFalse([c for c in calls if any("sk-ant" in a for a in c)])
        self.assertNotIn("sk-ant", run.stdout + run.stderr)

    def test_the_sweep_refuses_to_run_inside_claude_code(self):
        run, after, calls = self.run_setup(fresh_repo(), "--accounts", "1", "--repo", "acme/game", script=SWEEP,
                                           stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n", in_claude_code=True)
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn("runs only in your own terminal", run.stderr)
        self.assertNotIn("written", after)
        self.assertEqual(calls, [])

    def test_the_sweep_reaches_only_the_organizations_the_user_administers(self):
        member = lambda org, state, role: {"state": state, "role": role, "organization": {"login": org}}
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game", "studio/app", "club/x", "guild/y"],
                           memberships=[member("studio", "active", "admin"), member("club", "active", "member"),
                                        member("guild", "pending", "admin")],
                           org_repos={"studio": ["studio/app"], "club": ["club/x"], "guild": ["guild/y"]})
        run, after, _ = self.run_setup(state, "--accounts", "1", "--orgs", script=SWEEP,
                                       stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(sorted(repo for repo, _, _ in after["written"]), ["acme/game", "studio/app"])

    def test_a_plain_sweep_leaves_organizations_alone(self):
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game"], memberships="forbidden")
        run, after, calls = self.run_setup(state, "--accounts", "1", script=SWEEP,
                                           stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual([repo for repo, _, _ in after["written"]], ["acme/game"])
        self.assertFalse([c for c in calls if "user/memberships/orgs" in c])

    def test_a_failed_organization_lookup_stops_the_sweep_before_any_write(self):
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game"], memberships="forbidden")
        run, after, _ = self.run_setup(state, "--accounts", "1", "--orgs", script=SWEEP,
                                       stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn("cannot list your organizations", run.stderr)
        self.assertNotIn("written", after)

    def test_the_sweep_writes_nothing_for_a_bad_or_repeated_token(self):
        for name, tokens in (("not a token", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\npassword\n"),
                             ("same token twice", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\nsk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n"),
                             ("too few tokens", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n"),
                             ("an API key as a token", "sk-ant-api03-aaaaaaaaaaaaaaaaaaaa\nsk-ant-oat01-bbbbbbbbbbbbbbbbbbbb\n")):
            run, after, _ = self.run_setup(fresh_repo(), "--accounts", "2", "--repo", "acme/game",
                                           script=SWEEP, stdin=tokens)
            self.assertEqual(run.returncode, 2, name)
            self.assertNotIn("written", after, name)

    def test_the_sweep_sets_the_api_key_alone_with_no_account(self):
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game"])
        run, after, calls = self.run_setup(state, "--accounts", "0", "--api-key", script=SWEEP,
                                           stdin="sk-ant-api03-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(after["written"], [["acme/game", "ANTHROPIC_API_KEY", "sk-ant-api03-aaaaaaaaaaaaaaaaaaaa"]])
        self.assertFalse([c for c in calls if any("sk-ant" in a for a in c)])
        self.assertNotIn("sk-ant", run.stdout + run.stderr)

    def test_the_sweep_writes_nothing_without_an_account_or_a_real_key(self):
        for name, args, key in (("no account and no key", ["--accounts", "0"], ""),
                                ("a token as the key", ["--accounts", "0", "--api-key"],
                                 "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")):
            run, after, _ = self.run_setup(fresh_repo(), *args, "--repo", "acme/game", script=SWEEP, stdin=key)
            self.assertEqual(run.returncode, 2, name)
            self.assertNotIn("written", after, name)

    def test_the_ceiling_alone_is_set_without_asking_for_a_token(self):
        state = fresh_repo(owned=["acme/game", "acme/site", "acme/notes"],
                           with_workflow=["acme/game", "acme/site"])
        run, after, _ = self.run_setup(state, "--ceiling", "98", script=SWEEP, guard_settings='{"wrapUpAt": 90}')
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(sorted(after["variables"]), [["acme/game", "REVIEW_ACCOUNT_CEILING", "98"],
                                                      ["acme/site", "REVIEW_ACCOUNT_CEILING", "98"]])
        self.assertNotIn("written", after)
        self.assertNotIn("token", run.stderr)

    def test_without_a_ceiling_the_sweep_copies_the_usage_guards_percent(self):
        token = "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n"
        for name, settings, expected in (("a whole percent", '{\n  "wrapUpAt": 98\n}\n', "98"),
                ("the last key, with no comma after it", '{"compactAbovePercent": 35, "wrapUpAt": 100}', "100"),
                ("no settings file", None, None),
                ("no pause percent saved", '{"compactAbovePercent": 35}', None),
                ("CRLF line endings", '{\r\n  "wrapUpAt": 98\r\n}\r\n', "98"),
                ("a fraction", '{"wrapUpAt": 98.5}', None),
                ("an exponent JSON.stringify writes", '{"wrapUpAt": 1e+21}', None),
                ("a hand-written exponent", '{"wrapUpAt": 9e1}', None),
                ("a negative", '{"wrapUpAt": -98}', None), ("a string", '{"wrapUpAt": "98"}', None),
                ("zero", '{"wrapUpAt": 0}', None), ("past 100", '{"wrapUpAt": 150}', None)):
            run, after, _ = self.run_setup(fresh_repo(), "--accounts", "1", "--repo", "acme/game", script=SWEEP,
                                           stdin=token, guard_settings=settings)
            self.assertEqual(run.returncode, 0, name + run.stderr)
            self.assertEqual(len(after["written"]), 1, name)
            want = [["acme/game", "REVIEW_ACCOUNT_CEILING", expected]] if expected else None
            self.assertEqual(after.get("variables"), want, name)

    def test_an_unreadable_guard_settings_file_leaves_the_variable_and_the_run_goes_on(self):
        run, after, _ = self.run_setup(fresh_repo(), "--accounts", "1", "--repo", "acme/game", script=SWEEP,
                                       stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n",
                                       guard_settings='{"wrapUpAt": 98}', guard_mode=0)
        if os.access(os.path.join(self.dir, "config", "mods-data", "usage-guard", "settings.json"), os.R_OK):
            self.skipTest("this user or file system reads a file with no permissions")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(len(after["written"]), 1)
        self.assertNotIn("variables", after)

    def test_a_ceiling_outside_1_to_100_is_refused_before_any_call(self):
        for ceiling in ("0", "101", "9x", "-5", "050"):
            run, after, calls = self.run_setup(fresh_repo(), "--ceiling", ceiling, "--repo", "acme/game",
                                               script=SWEEP)
            self.assertEqual(run.returncode, 2, ceiling)
            self.assertEqual(calls, [], ceiling)

    def test_an_api_key_or_a_later_token_stands_in_for_the_first_token(self):
        run, _, _ = self.run_setup(fresh_repo(secrets=["ANTHROPIC_API_KEY"]), "--check")
        self.assertIn("ok       secret ANTHROPIC_API_KEY, with no account token", run.stdout)
        self.assertNotIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN", run.stdout)
        # With a later account's token, the key pays for the first attempts only.
        run, _, _ = self.run_setup(fresh_repo(secrets=["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN_2"]), "--check")
        self.assertIn("ok       secret ANTHROPIC_API_KEY, with no first account token", run.stdout)
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_2 (account 2)", run.stdout)
        self.assertNotIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN (", run.stdout)
        # With no key, every attempt runs on the first later account.
        run, _, _ = self.run_setup(fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN_2"]), "--check")
        self.assertIn("ok       no CLAUDE_CODE_OAUTH_TOKEN, with a later account's token", run.stdout)
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_2 (account 2)", run.stdout)
        self.assertNotIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN (", run.stdout)

    def test_names_that_could_break_out_of_a_string_are_refused(self):
        for args in (["--branch", 'ma"in'], ["--require", "a\\b"], ["--approvals", "11"],
                     ["--merge-style", "fast"]):
            run, _, calls = self.run_setup(fresh_repo(), *args)
            self.assertEqual(run.returncode, 2, args)
            self.assertEqual(calls, [], args)

    def test_the_app_counts_as_seen_once_it_has_commented(self):
        bot = comment("review", login="claude[bot]")
        run, _, _ = self.run_setup(fresh_repo(comments=[bot]), "--check")
        self.assertIn("ok       Claude GitHub App", run.stdout)
        run, _, _ = self.run_setup(fresh_repo(), "--check")
        self.assertIn("note     Claude GitHub App not confirmed", run.stdout)


class GitHubWrites(unittest.TestCase):
    """The test fake refuses what GitHub refuses, so no write passes here that fails there."""

    STATUS = "repos/o/r/statuses/" + "a" * 40

    def test_status_descriptions_as_github_takes_them(self):
        # Each row was sent to GitHub's real statuses API, which took or refused it.
        rows = [
            ("plain text", "Routine review", True), ("a 4-byte emoji", "Routine review \U0001f7e2", False),
            ("3-byte characters", "Routine review ✓ ·", True),
            ("140 characters", "x" * 140, True), ("141 characters", "x" * 141, False), ("empty", "", True),
        ]
        for name, description, taken in rows:
            with self.subTest(name):
                body = {"state": "success", "context": "Review gate", "description": description}
                self.assertEqual(github_writes.refusal("POST", self.STATUS, body) is None, taken)

    def test_check_runs_as_github_takes_them(self):
        create = "repos/o/r/check-runs"
        done = {"name": "Review gate", "head_sha": "a" * 40, "status": "completed", "conclusion": "success",
                "output": {"title": "Routine review", "summary": "Passed."}}
        rows = [
            ("a completed run", done, True),
            ("completed with no conclusion", dict(done, conclusion=None), False),
            ("an unknown conclusion", dict(done, conclusion="passed"), False),
            ("output with no summary", dict(done, output={"title": "Routine review"}), False),
            ("a summary at the limit", dict(done, output={"title": "t", "summary": "x" * 65535}), True),
            ("a summary past the limit", dict(done, output={"title": "t", "summary": "x" * 65536}), False),
            ("no head_sha", {k: v for k, v in done.items() if k != "head_sha"}, False),
        ]
        for name, body, taken in rows:
            with self.subTest(name):
                self.assertEqual(github_writes.refusal("POST", create, body) is None, taken)

    def test_every_title_becomes_a_description_github_takes(self):
        rows = [
            ("the verdict emoji goes", "Routine review \U0001f7e2", "Routine review"),
            ("a run of spaces closes up", "Routine  and\tdeep reviews", "Routine and deep reviews"),
            ("a long title is cut at 140", "y" * 150, "y" * 140),
        ]
        for name, title, description in rows:
            with self.subTest(name):
                self.assertEqual(gate._status_description(title), description)
                body = {"state": "success", "context": "Review gate", "description": description}
                self.assertIsNone(github_writes.refusal("POST", self.STATUS, body))

    def test_setup_writes_as_github_takes_them(self):
        # Limits from GitHub's REST reference for each endpoint the setup script writes to.
        pull_request = {"type": "pull_request", "parameters": {
            "required_approving_review_count": 0, "dismiss_stale_reviews_on_push": True,
            "require_code_owner_review": False, "require_last_push_approval": False,
            "required_review_thread_resolution": False, "allowed_merge_methods": ["merge"]}}
        checks = {"type": "required_status_checks", "parameters": {
            "strict_required_status_checks_policy": False, "required_status_checks": [{"context": "Review gate"}]}}
        ruleset = {"name": "main-protection", "target": "branch", "enforcement": "active",
                   "bypass_actors": [], "rules": [{"type": "deletion"}, pull_request, checks]}

        def with_rule(rule):
            return dict(ruleset, rules=[rule])

        rows = [
            ("a full ruleset", "POST", "repos/o/r/rulesets", ruleset, True),
            ("a ruleset with no enforcement", "POST", "repos/o/r/rulesets",
             {k: v for k, v in ruleset.items() if k != "enforcement"}, False),
            ("a replaced ruleset may leave out its name", "PUT", "repos/o/r/rulesets/7",
             {k: v for k, v in ruleset.items() if k != "name"}, True),
            ("an unknown enforcement", "PUT", "repos/o/r/rulesets/7", dict(ruleset, enforcement="on"), False),
            ("an unknown rule type", "PUT", "repos/o/r/rulesets/7", with_rule({"type": "review_gate"}), False),
            ("a pull_request rule missing a parameter", "PUT", "repos/o/r/rulesets/7",
             with_rule({"type": "pull_request", "parameters": {"required_approving_review_count": 0}}), False),
            ("no merge method allowed", "PUT", "repos/o/r/rulesets/7", with_rule(
                {"type": "pull_request", "parameters": dict(pull_request["parameters"], allowed_merge_methods=[])}),
             False), ("a status check with no context", "PUT", "repos/o/r/rulesets/7", with_rule(
                {"type": "required_status_checks", "parameters": dict(
                    checks["parameters"], required_status_checks=[{"integration_id": 1}])}), False),
            ("an unknown bypass actor", "PUT", "repos/o/r/rulesets/7",
             dict(ruleset, bypass_actors=[{"actor_id": 5, "actor_type": "Admin"}]), False),
            ("merge settings as booleans", "PATCH", "repos/o/r", {"allow_merge_commit": True}, True),
            ("a merge setting as text", "PATCH", "repos/o/r", {"allow_merge_commit": "yes"}, False),
            ("a label", "POST", "repos/o/r/labels", {"name": "x", "color": "B60205", "description": "d"}, True),
            ("a label color with a #", "POST", "repos/o/r/labels", {"name": "x", "color": "#B60205"}, False),
            ("a label description at 100", "POST", "repos/o/r/labels", {"name": "x", "description": "d" * 100}, True),
            ("a label description at 101", "POST", "repos/o/r/labels", {"name": "x", "description": "d" * 101},
             False),
            ("a secret", "PUT", "repos/o/r/actions/secrets/CLAUDE_CODE_OAUTH_TOKEN_2", {"value": "t"}, True),
            ("a secret named GITHUB_", "PUT", "repos/o/r/actions/secrets/GITHUB_TOKEN", {"value": "t"}, False),
            ("a secret name starting with a digit", "PUT", "repos/o/r/actions/secrets/2TOKEN", {"value": "t"},
             False),
            ("a secret at 48 KB", "PUT", "repos/o/r/actions/secrets/T", {"value": "x" * 49152}, True),
            ("a secret past 48 KB", "PUT", "repos/o/r/actions/secrets/T", {"value": "x" * 49153}, False),
        ]
        for name, method, path, body, taken in rows:
            with self.subTest(name):
                self.assertEqual(github_writes.refusal(method, path, body) is None, taken)

    def test_a_write_with_no_rule_is_refused(self):
        self.assertIn("no rule", github_writes.refusal("DELETE", "repos/o/r/check-runs/1", None))


if __name__ == "__main__":
    unittest.main()
