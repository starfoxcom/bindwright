"""Tests for .claude/hooks/attribution-chars.py, this repo's own guard that refuses a git or GitHub
write whose text the No AI attribution check would refuse for its characters. It runs the real hook
on a tool call, with the attribution guard's real command reader beside it.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(ROOT, ".claude", "hooks", "attribution-chars.py")


def run_hook(command, cwd):
    event = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": cwd}
    done = subprocess.run([sys.executable, HOOK], input=json.dumps(event), capture_output=True,
                          text=True, encoding="utf-8", timeout=60)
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

    def test_refuses_only_writes_whose_text_the_check_refuses(self):
        cases = [
            ("a PR body file with an accented letter", "gh pr create --title t --body-file {file}",
             "Notes: the Spanish tag is café.", "é"),
            ("a PR body file with an entity the check decodes", "gh pr edit 1 --body-file {file}",
             "caf&eacute;", "é"),
            ("an issue comment written inline", 'gh issue comment 5 --body "señal"', None, "ñ"),
            ("a commit message", 'git commit -m "fix: café menu"', None, "é"),
            ("a PR body file in English with an emoji and a dash", "gh pr create --title t --body-file {file}",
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
