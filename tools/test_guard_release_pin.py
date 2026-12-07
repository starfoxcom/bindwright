"""Tests for .claude/hooks/release-pin.py, this repo's own guard that refuses a Bindwright release until
the wrights marketplace pins it. The marketplace read is the network, so it is the one stand-in; the
command reader is the real one from version-check.py, run with the helper's shell parser in this repo.
"""

import importlib.util
import os
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(ROOT, ".claude", "hooks", "release-pin.py")
HELPER = os.path.join(ROOT, "helper")
VERSION = "8.10.0"
ZIP = f"https://github.com/starfoxcom/bindwright/releases/download/v{VERSION}/bindwright-{VERSION}.zip"


def load_hook():
    spec = importlib.util.spec_from_file_location("release_pin", HOOK)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ReleasePinTest(unittest.TestCase):
    def setUp(self):
        self.hook = load_hook()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.project = folder.name
        with open(os.path.join(self.project, "VERSION"), "w", encoding="utf-8") as handle:
            handle.write(f"v{VERSION}\n")
        patcher = mock.patch.dict(os.environ, {"BINDWRIGHT_HELPER": HELPER})
        patcher.start()
        self.addCleanup(patcher.stop)

    def refusal(self, command, pin=(VERSION, ZIP)):
        """The hook's answer for the command, with the marketplace pinning `pin` or failing with it."""
        def read():
            if isinstance(pin, Exception):
                raise pin
            return pin
        with mock.patch.object(self.hook, "marketplace_pin", side_effect=read):
            return self.hook.refusal(command, "bash", self.project)

    def test_a_release_of_the_repo_version_waits_for_its_pin(self):
        rows = [
            ("a tag with its pin merged", f"git tag v{VERSION}", (VERSION, ZIP), None),
            ("a tag on an older pin", f"git tag v{VERSION}", ("8.9.0", ZIP), "pins Bindwright 8.9.0"),
            ("a release on an older pin", f"gh release create v{VERSION} --notes-file n.md", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a pin whose zip names another release", f"git tag v{VERSION}", (VERSION, ZIP.replace(VERSION, "8.9.0")),
             f"pins Bindwright {VERSION}"),
            ("a tag behind a wrapper", f"env A=1 git tag v{VERSION}", ("8.9.0", ZIP), "pins Bindwright 8.9.0"),
            ("an unreadable marketplace", f"git tag v{VERSION}", self.hook.PinUnreadable("HTTP 502"),
             "could not be read (HTTP 502)"),
            ("a tag built at run time on an older pin", 'git tag "v$(cat VERSION)"', ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a release built at run time on an older pin", 'gh release create "v$(cat VERSION)" --notes-file n.md',
             ("8.9.0", ZIP), "pins Bindwright 8.9.0"),
            ("a tag behind a run-time option on an older pin", f"git tag $SIGN v{VERSION}", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a tag built at run time with its pin merged", 'git tag "v$(cat VERSION)"', (VERSION, ZIP), None),
            ("a tag named by a whole run-time word", 'git tag -a "$TAG" -m x', ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a tag whose name a wrapper supplies", f"echo v{VERSION} | xargs git tag", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a release whose action is built at run time", f'gh release "$A" v{VERSION}', ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a gh command built at run time", "gh $ARGS", ("8.9.0", ZIP), "pins Bindwright 8.9.0"),
            ("a git subcommand a wrapper substitutes", f"echo tag | xargs -I% git % v{VERSION}", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a gh group a wrapper substitutes", f"echo release | xargs -I% gh % create v{VERSION}", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a gh action a wrapper substitutes", f"echo create | xargs -I% gh release % v{VERSION}", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a tag mode a wrapper turns into a value", f"echo -m | xargs -I% git tag % -d v{VERSION}", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a tag whose name a wrapper substitutes", f"echo {VERSION} | xargs -I% git tag v%", ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a tag after a git option the reader does not know", f"git --shallow-file x tag v{VERSION}",
             ("8.9.0", ZIP), "pins Bindwright 8.9.0"),
            ("a tag with options whose name a wrapper supplies", f"echo v{VERSION} | xargs git tag -a -m release",
             ("8.9.0", ZIP), "pins Bindwright 8.9.0"),
            ("a gh release a wrapper completes", f'echo "create v{VERSION}" | xargs gh release', ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
            ("a git command a wrapper completes", f'echo "tag v{VERSION}" | xargs git', ("8.9.0", ZIP),
             "pins Bindwright 8.9.0"),
        ]
        for name, command, pin, expected in rows:
            with self.subTest(name):
                answer = self.refusal(command, pin)
                if expected is None:
                    self.assertIsNone(answer)
                else:
                    self.assertIn(expected, answer or "")

    def test_what_releases_no_bindwright_version_runs(self):
        rows = [
            ("another project's release", "gh release create v2.8.0 -R starfoxcom/findwright --notes-file n.md"),
            ("a backup tag", "git tag backup-before-merge"),
            ("a tag deleted", f"git tag -d v{VERSION}"),
            ("the tags listed by a run-time pattern", 'git tag -l "$PATTERN"'),
            ("the tags listed", "git tag"),
            ("a fetch behind a wrapper", "timeout 60 git fetch --tags"),
            ("a tag deleted behind a wrapper", f"env A=1 git tag -d v{VERSION}"),
            ("the tags listed behind a wrapper", "env A=1 git tag -l"),
            ("an API call with a run-time path", 'gh api "repos/$REPO/pulls"'),
            ("gh's status with the exit code printed", "gh status; echo $?"),
            ("a release PR, which comes before the pin", f"gh pr create --head release/v{VERSION} --base main"),
            ("the command only printed", f'echo "git tag v{VERSION}"'),
            ("no release at all", "git status"),
        ]
        for name, command in rows:
            with self.subTest(name):
                self.assertIsNone(self.refusal(command, ("8.9.0", ZIP)))

    def test_an_unreadable_release_command_is_blocked(self):
        with mock.patch.dict(os.environ, {"BINDWRIGHT_HELPER": os.path.join(self.project, "no-helper")}):
            answer = self.refusal(f"git tag v{VERSION}", ("8.9.0", ZIP))
        self.assertIn("could not read it", answer or "")

    def test_a_check_out_of_time_is_blocked_with_why(self):
        with mock.patch.object(self.hook.READER, "shell_commands", side_effect=self.hook.READER.OutOfTime()):
            answer = self.refusal(f"git tag v{VERSION}", ("8.9.0", ZIP))
        self.assertIn("did not finish", answer or "")


if __name__ == "__main__":
    unittest.main()
