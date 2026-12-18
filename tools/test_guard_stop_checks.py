"""Tests for _core/project-template/.claude/hooks/stop-checks.py, the Stop hook that makes a cloud
session run the project's checks before its turn ends.

Each test runs the hook as a subprocess with the Stop event on stdin, as Claude Code does, in a
real git repo of its own. The checks are small Python one-liners built with sys.executable, so
they behave the same on Windows and Linux.
"""

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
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

    def write_config(self, commands, project=None):
        folder = os.path.join(project or self.project, ".claude")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "stop-checks.txt"), "w", encoding="utf-8") as handle:
            handle.write("\n".join(commands) + "\n")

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

    def test_not_a_git_repo_exits_0_without_running_a_check(self):
        outside = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, outside, True)
        self.write_config([FAILING], project=outside)
        env = dict(os.environ, CLAUDE_PROJECT_DIR=outside, CLAUDE_CODE_REMOTE="true",
                   GIT_CEILING_DIRECTORIES=os.path.dirname(outside))
        done = subprocess.run([sys.executable, "-I", HOOK], env=env, capture_output=True,
                              input=json.dumps(stop_event(outside)).encode("utf-8"), timeout=120)
        self.assertEqual(done.returncode, 0)
        self.assertNotIn(b"lint report line", done.stderr)

    def test_skipped_lines_leave_no_command_and_exit_0(self):
        # A byte order mark, as some Windows editors write, must not hide the first `#`.
        self.write_config(["\ufeff# header", "", "   ", "{{LINT_COMMAND}}", "npm run {{TEST_COMMAND}}"])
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



class TimeoutTest(unittest.TestCase):
    """The full run's 1800 s cannot be waited out in a test, so this calls the hook's own
    run_command with a short limit."""

    def test_a_command_past_its_time_is_killed_with_the_child_it_started(self):
        spec = importlib.util.spec_from_file_location("stop_checks", HOOK)
        hook = importlib.util.module_from_spec(spec)
        writes_bytecode, sys.dont_write_bytecode = sys.dont_write_bytecode, True
        try:  # no __pycache__ beside the shipped template
            spec.loader.exec_module(hook)
        finally:
            sys.dont_write_bytecode = writes_bytecode
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        sleeper = "[sys.executable, '-c', 'import time; time.sleep(5)']"
        command = ('%s -c "import subprocess, sys, time; child = subprocess.Popen(%s); '
                   "open('child.pid', 'w').write(str(child.pid)); time.sleep(5)\"" % (PYTHON, sleeper))
        started = time.monotonic()
        code, _ = hook.run_command(command, folder, 3)
        self.assertIsNone(code)
        self.assertLess(time.monotonic() - started, 30)
        if os.name == "nt":
            # Windows has no process group to kill, and cloud sessions run on Linux; wait out the
            # two 5 s sleeps so the temp folder can be removed.
            time.sleep(6)
            return
        with open(os.path.join(folder, "child.pid"), encoding="utf-8") as handle:
            child = int(handle.read())
        for _ in range(50):
            try:
                os.kill(child, 0)
            except ProcessLookupError:
                return
            time.sleep(0.1)
        self.fail("the child the command started is still running")


if __name__ == "__main__":
    unittest.main()
