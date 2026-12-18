"""Tests for _core/project-template/.claude/hooks/stop-checks.py, the Stop hook that makes a cloud
session run the project's checks before its turn ends.

Each test runs the hook as a subprocess with the Stop event on stdin, as Claude Code does, in a
real git repo of its own. The checks are small Python one-liners built with sys.executable, so
they behave the same on Windows and Linux.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(ROOT, "_core", "project-template", ".claude", "hooks", "stop-checks.py")
SESSION = "sess-1"
PYTHON = '"%s"' % sys.executable
PASSING = '%s -c "import sys; sys.exit(0)"' % PYTHON
FAILING = '%s -c "import sys; print(\'lint report line\'); sys.exit(1)"' % PYTHON
COUNTER = os.path.join(".git", "stop-checks", SESSION + ".json")


def stop_event(project, **fields):
    event = {"session_id": SESSION, "stop_hook_active": False, "cwd": project,
             "hook_event_name": "Stop"}
    event.update(fields)
    return event


class StopChecksTest(unittest.TestCase):
    def setUp(self):
        self.project = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.project, True)
        subprocess.run(["git", "init", "-q", self.project], check=True)

    def write_config(self, commands):
        folder = os.path.join(self.project, ".claude")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "stop-checks.json"), "w", encoding="utf-8") as handle:
            json.dump({"commands": commands}, handle)

    def write_counter(self, tries):
        path = os.path.join(self.project, COUNTER)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            json.dump({"tries": tries}, handle)

    def counter_exists(self):
        return os.path.isfile(os.path.join(self.project, COUNTER))

    def run_hook(self, event, cloud=True):
        env = dict(os.environ, CLAUDE_PROJECT_DIR=self.project)
        env.pop("CLAUDE_CODE_REMOTE", None)
        if cloud:
            env["CLAUDE_CODE_REMOTE"] = "true"
        return subprocess.run([sys.executable, "-I", HOOK], input=json.dumps(event).encode("utf-8"),
                              capture_output=True, env=env, timeout=120)

    def test_not_in_a_cloud_session_exits_0_and_runs_nothing(self):
        self.write_config([FAILING])
        done = self.run_hook(stop_event(self.project), cloud=False)
        self.assertEqual(done.returncode, 0)
        self.assertEqual(done.stderr, b"")
        self.assertFalse(self.counter_exists())

    def test_no_config_file_exits_0(self):
        done = self.run_hook(stop_event(self.project))
        self.assertEqual(done.returncode, 0)
        self.assertEqual(done.stderr, b"")

    def test_placeholder_only_commands_exit_0(self):
        self.write_config(["", "   ", "{{LINT_COMMAND}}", "npm run {{TEST_COMMAND}}"])
        done = self.run_hook(stop_event(self.project))
        self.assertEqual(done.returncode, 0)
        self.assertEqual(done.stderr, b"")
        self.assertFalse(self.counter_exists())

    def test_all_commands_passing_exits_0_and_clears_the_counter(self):
        self.write_config([PASSING, PASSING])
        self.write_counter(2)
        done = self.run_hook(stop_event(self.project))
        self.assertEqual(done.returncode, 0)
        self.assertFalse(self.counter_exists())

    def test_failing_command_exits_2_and_stderr_names_it_and_shows_its_output(self):
        self.write_config([PASSING, FAILING, PASSING])
        done = self.run_hook(stop_event(self.project))
        self.assertEqual(done.returncode, 2)
        stderr = done.stderr.decode("utf-8")
        self.assertIn(FAILING, stderr)
        self.assertIn("exited with code 1", stderr)
        self.assertIn("lint report line", stderr)
        self.assertTrue(self.counter_exists())

    def test_three_retries_then_give_up_then_a_fresh_turn_checks_again(self):
        # Retries after the first arrive with stop_hook_active set, as Claude Code sends them.
        self.write_config([FAILING])
        for attempt in range(3):
            with self.subTest(attempt=attempt):
                event = stop_event(self.project, stop_hook_active=attempt > 0)
                self.assertEqual(self.run_hook(event).returncode, 2)
        done = self.run_hook(stop_event(self.project, stop_hook_active=True))
        self.assertEqual(done.returncode, 0)
        self.assertIn("stopped asking after 3 tries", done.stderr.decode("utf-8"))
        self.assertFalse(self.counter_exists())
        self.assertEqual(self.run_hook(stop_event(self.project)).returncode, 2)


if __name__ == "__main__":
    unittest.main()
