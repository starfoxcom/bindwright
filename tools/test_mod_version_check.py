"""Tests for tools/mod_version_check.py, which fails a mod change that keeps the mod's version."""

import contextlib
import importlib.util
import io
import os
import subprocess
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location("mod_version_check", os.path.join(ROOT, "tools", "mod_version_check.py"))
check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check)

MOD = "_core/global-template/mods/tasks"
MANIFEST = MOD + "/.claude-plugin/plugin.json"
ODD = "_core/global-template/mods/odd"
CHANGELOG = "CHANGELOG.md"
FRAGMENT = "changelog.d/feature-x.md"


def manifest(version):
    return '{"name": "tasks", "version": "%s"}\n' % version


def changelog(*added):
    """A changelog whose [Unreleased] entry from the base cites an older tasks version, plus `added`."""
    entries = "".join("- %s\n" % entry for entry in added)
    return ("# Changelog\n\n## [Unreleased]\n\n%s- Old (tasks 1.4.0, #1).\n\n"
            "## [v1.0.0] - 2026-01-01\n\n- Shipped (tasks 1.3.0, #0).\n" % entries)


def raised_to_151(entry):
    """A change that edits the tasks mod's code, raises it to 1.5.1 and adds `entry`."""
    return {MOD + "/hooks/register.ts": "b", MANIFEST: manifest("1.5.1"), CHANGELOG: changelog(entry)}


# Each row: the paths the change writes (path inside the repo -> text, or None to delete the file or
# folder) and the mods it reports.
ROWS = [
    ("code changed with a higher version passes", {MOD + "/hooks/register.ts": "b", MANIFEST: manifest("1.5.1")}, []),
    ("code changed with the version kept fails", {MOD + "/hooks/register.ts": "b"}, ["tasks"]),
    ("a lower version fails", {MOD + "/hooks/register.ts": "b", MANIFEST: manifest("1.4.9")}, ["tasks"]),
    ("a version that is not x.y.z fails", {MOD + "/hooks/register.ts": "b", MANIFEST: manifest("next")}, ["tasks"]),
    ("tests alone need no new version", {MOD + "/tests/rules.test.ts": "b", MOD + "/hooks/a.test.ts": "b"}, []),
    ("helper script tests alone need no new version", {MOD + "/test-helper/sweep.spec.cjs": "b"}, []),
    ("a spec file outside a test folder needs no new version", {MOD + "/hooks/sweep.spec.cjs": "b"}, []),
    ("a changed file whose name git quotes still counts", {MOD + "/hooks/café.ts": "b"}, ["tasks"]),
    ("a mod whose base manifest names no version passes", {ODD + "/hooks/register.ts": "b"}, []),
    ("a file named like a test word is still code", {MOD + "/hooks/latest.ts": "b"}, ["tasks"]),
    ("Markdown alone needs no new version", {MOD + "/README.md": "b"}, []),
    ("a mod new since the base passes", {"_core/global-template/mods/fresh/hooks/register.ts": "a"}, []),
    ("a mod deleted since the base passes", {MOD: None}, []),
    ("a file moved to another mod checks the mod it left",
     {MOD + "/hooks/register.ts": None, "_core/global-template/mods/fresh/hooks/register.ts": "a"}, ["tasks"]),
    ("a file outside the mods is not checked", {"engine/home.py": "b"}, []),
    ("an added entry citing the manifest's version passes", raised_to_151("New (tasks 1.5.1, #2)."), []),
    ("an added entry citing another version fails", raised_to_151("New (tasks 1.5.0, #2)."), ["tasks"]),
    ("each citation in a group is checked",
     {CHANGELOG: changelog("Both (odd 2.0.0, tasks 1.4.9).")}, ["tasks"]),
    ("a citation of a name that is no mod is ignored",
     {CHANGELOG: changelog("Runtime (node 22.16.0, #4).")}, []),
    ("a fragment citing the manifest's version passes",
     {MOD + "/hooks/register.ts": "b", MANIFEST: manifest("1.5.1"),
      FRAGMENT: "### Fixed\n\n- New (tasks 1.5.1, #2).\n"}, []),
    ("a fragment citing another version fails",
     {MOD + "/hooks/register.ts": "b", MANIFEST: manifest("1.5.1"),
      FRAGMENT: "### Fixed\n\n- New (tasks 1.5.0, #2).\n"}, ["tasks"]),
]


class ModVersionCheckTest(unittest.TestCase):
    def _git(self, repo, *args):
        subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                       check=True, capture_output=True)

    def _write(self, repo, files):
        for rel, text in files.items():
            if text is None:
                self._git(repo, "rm", "-r", "-q", rel)
                continue
            path = os.path.join(repo, *rel.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text)

    def test_rows(self):
        with tempfile.TemporaryDirectory() as repo:
            self._git(repo, "init", "-q", "-b", "base")
            self._write(repo, {MANIFEST: manifest("1.5.0"), MOD + "/hooks/register.ts": "a",
                               MOD + "/README.md": "a", "engine/home.py": "a", CHANGELOG: changelog(),
                               ODD + "/.claude-plugin/plugin.json": '{"name": "odd"}\n',
                               ODD + "/hooks/register.ts": "a"})
            self._git(repo, "add", "-A")
            self._git(repo, "commit", "-q", "-m", "base")
            cwd = os.getcwd()
            os.chdir(repo)
            try:
                for index, (name, change, expected) in enumerate(ROWS):
                    with self.subTest(name):
                        self._git(repo, "checkout", "-q", "-b", "work-%d" % index, "base")
                        self._write(repo, change)
                        self._git(repo, "add", "-A")
                        self._git(repo, "commit", "-q", "-m", "change")
                        found = check.problems("base")
                        self.assertEqual([line.split(":")[0] for line in found], expected)
            finally:
                os.chdir(cwd)

    def test_a_merge_back_of_shipped_code_passes(self):
        # A release fixes the mod's code under the version it names, then merges back into an
        # integration branch that already named that version with the earlier code.
        with tempfile.TemporaryDirectory() as repo:
            self._git(repo, "init", "-q", "-b", "develop")
            self._write(repo, {MANIFEST: manifest("1.5.0"), MOD + "/hooks/register.ts": "a"})
            self._git(repo, "add", "-A")
            self._git(repo, "commit", "-q", "-m", "base")
            self._git(repo, "checkout", "-q", "-b", "main")
            self._write(repo, {MOD + "/hooks/register.ts": "fixed"})
            self._git(repo, "commit", "-q", "-am", "release fix")
            self._git(repo, "tag", "v1.0.0")
            cwd = os.getcwd()
            os.chdir(repo)
            try:
                self._git(repo, "checkout", "-q", "-b", "cascade", "develop")
                self._git(repo, "merge", "-q", "--no-ff", "main", "-m", "cascade")
                self.assertEqual(check.problems("develop"), [])
                # A later change on top of the shipped code still needs a new version.
                self._write(repo, {MOD + "/hooks/register.ts": "more"})
                self._git(repo, "commit", "-q", "-am", "more")
                self.assertEqual([line.split(":")[0] for line in check.problems("develop")], ["tasks"])
            finally:
                os.chdir(cwd)

    def test_an_option_never_reaches_git(self):
        for option, exit_code in [("--help", 0), ("--no-such-option", 2)]:
            with self.subTest(option), mock.patch.object(check, "_git") as git:
                with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(SystemExit) as stopped:
                        check.main([option])
                self.assertEqual(stopped.exception.code, exit_code)
                git.assert_not_called()


if __name__ == "__main__":
    unittest.main()
