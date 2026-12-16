"""Tests for .claude/hooks/attribution-chars.py, this repo's own guard that refuses a commit message
or PR title or body that the No AI attribution check would refuse for its characters. It runs the
real hook on a tool call, with the attribution guard's real command reader beside it.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(ROOT, ".claude", "hooks", "attribution-chars.py")
HELPER = os.path.join(ROOT, "helper")


def run_hook(command, cwd):
    event = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": cwd}
    # The guard parses commands with the helper setup installs; here, the repo's own copy.
    env = dict(os.environ, BINDWRIGHT_HELPER=HELPER)
    done = subprocess.run([sys.executable, HOOK], input=json.dumps(event), capture_output=True,
                          text=True, encoding="utf-8", env=env, timeout=60)
    if not done.stdout.strip():
        return None
    return json.loads(done.stdout)["hookSpecificOutput"]["permissionDecisionReason"]


class AttributionCharsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name.replace("\\", "/")

    def body_file(self, text):
        path = f"{self.folder}/body.md"
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        return path

    def test_refuses_only_the_texts_the_check_reads(self):
        cases = [
            ("a PR body file with an accented letter", 'gh pr create --title t --body-file "{file}"',
             "Notes: the Spanish tag is café.", "é"),
            ("a PR body file with an entity the check decodes", 'gh pr edit 1 --body-file "{file}"',
             "caf&eacute;", "é"),
            ("a PR body file that names a file with an accented letter", 'gh pr create -t t -F "{file}"',
             "See page/i18n/español.md.", "ñ"),
            ("a PR title", 'gh pr create --title "Menú fix" --body x', None, "ú"),
            ("a commit message", 'git commit -m "fix: café menu"', None, "é"),
            ("a commit message after switches", 'git commit -am "fix: café menu"', None, "é"),
            ("a commit that names a file with an accented letter", 'git commit -m "fix: menu" -- docs/café.md',
             None, None),
            ("an issue comment, which the check never reads", 'gh issue comment 5 --body "señal"', None, None),
            ("release notes, which the check never reads", 'gh release create v1.0.0 --notes-file "{file}"',
             "Needs Node ≥ 22 and café.", None),
            ("a PR body file in English with an emoji and a dash", 'gh pr create --title t --body-file "{file}"',
             "Works — ✅ all green.", None),
            ("a command that writes nothing to GitHub", 'echo "café"', None, None),
        ]
        for name, command, body, refused in cases:
            with self.subTest(name):
                if body is not None:
                    command = command.format(file=self.body_file(body))
                reason = run_hook(command, self.folder)
                if refused is None:
                    self.assertIsNone(reason)
                else:
                    self.assertIn(f"U+{ord(refused):04X}", reason or "")
                    self.assertIn("attribution characters", reason)


if __name__ == "__main__":
    unittest.main()
