"""Long commands stay fast in every guard's text checks. A check past the hook's timeout ends in
a refusal of the command, so a pattern whose time grows with the square or cube of the input
would refuse ordinary long commands and PR bodies."""
import importlib.util
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from temp_folder import temp_folder  # noqa: E402

# The hooks load from the templates, where a __pycache__ folder would ship with every bind.
sys.dont_write_bytecode = True

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOKS = os.path.join(REPO, "_core", "global-template", "hooks")
PROJECT_HOOKS = os.path.join(REPO, "_core", "project-template", ".claude", "hooks")
# Each row runs in milliseconds; the patterns this guards against took from 3 s to minutes.
SECONDS = 1.0


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class LongInputTest(unittest.TestCase):

    def setUp(self):
        self.rules = load("tool_rules", os.path.join(HOOKS, "tool-rules.py"))
        folder = temp_folder(self)
        self.rules.OBSERVED_LOG = os.path.join(folder, "observed.jsonl")
        self.rules.GIT_BASH = True
        self.attribution = load("no_ai_attribution_hook", os.path.join(HOOKS, "no-ai-attribution.py"))
        self.version = load("version_check", os.path.join(PROJECT_HOOKS, "version-check.py"))

    def test_each_check_finishes_long_input_in_time(self):
        scan = self.attribution.ATTRIBUTION.search
        rows = [
            ("observe log: a long run with no digit", lambda t: self.rules.refusal(t, "bash"),
             "gh pr create --body " + "x" * 40000),
            ("tool rules: PowerShell here-strings that never close", lambda t: self.rules.refusal(t, "powershell"),
             "@'\n" * 6000),
            ("tool rules: a here-document full of `(`", lambda t: self.rules.refusal(t, "bash"),
             "cat <<EOF\n" + "(" * 100000 + "\nEOF"),
            *[(f"tool rules: one line of repeated `{word}`", lambda t: self.rules.refusal(t, "bash"),
               (word + " ") * (100000 // len(word)))
              for word in ("gh pr merge", "gh run rerun", "git stash", "gh pr create", "git show", "git commit -m",
                           "gh pr edit --title", "(cp", "(mkdir", "cp a", "> x", "1", "{", "then")],
            # The after-command check looks for a commit before it reads git, so a line of many `git` heads with
            # no `commit` after them is its slowest input.
            *[(f"length notes: one line of repeated `{word}`", self.rules.MENTIONS_COMMIT.search,
               (word + " ") * (100000 // len(word)))
              for word in ("git show", "git", "git -C x")],
            *[(f"tool rules: a branch switch before many blank lines ({shell})",
               # Enough lines that a quadratic read takes seconds, few enough that a linear one stays far under.
               lambda t, shell=shell: self.rules.refusal(t, shell), "git checkout x" + "\n" * 30000)
              for shell in ("bash", "powershell")],
            ("attribution: one line of repeated `gh pr`", self.attribution.routes_in, "gh pr " * 3000),
            ("attribution: one line of repeated `git config`", self.attribution.routes_in, "git config " * 2000),
            ("attribution: a long separator run after `made by`", scan, "made by" + " " * 20000 + "x"),
            ("attribution: a long separator run after `ai`", scan, "ai" + " " * 20000 + "x"),
            ("attribution: a long blank run after a co-author trailer", scan,
             "Co-Authored-By" + " " * 20000 + "x"),
            ("version check: repeated `gh pr`", self.version.may_be_release, "gh pr " * 3000),
        ]
        for name, check, text in rows:
            with self.subTest(name):
                start = time.perf_counter()
                check(text)
                self.assertLess(time.perf_counter() - start, SECONDS)


if __name__ == "__main__":
    unittest.main()
