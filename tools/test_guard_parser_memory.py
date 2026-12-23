"""The guard's shell parser starts on every command a hook reads, so one read stays small. Past this
size, a few sessions running commands at once push a small computer into swapping."""
import json
import os
import shutil
import sys
import tempfile
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARSER = os.path.join(REPO, "helper", "hooks", "shell-words.mjs")
# The baseline compiler alone peaks near 70 MB; every supported Node passes 160 MB when V8's
# optimizing compiler takes the PowerShell grammar too.
PEAK_MEGABYTES = 140


@unittest.skipUnless(hasattr(os, "wait4"), "reads a process's peak memory through POSIX wait4")
@unittest.skipIf(shutil.which("node") is None, "the parser needs Node")
class ParserMemoryTest(unittest.TestCase):

    def test_reading_a_powershell_command_stays_small(self):
        with tempfile.TemporaryFile() as given, tempfile.TemporaryFile() as printed:
            given.write(b"Get-Content a.md | gh pr create -F -")
            given.seek(0)
            process = os.posix_spawnp("node", ["node", PARSER, "powershell"], os.environ, file_actions=[
                (os.POSIX_SPAWN_DUP2, given.fileno(), 0), (os.POSIX_SPAWN_DUP2, printed.fileno(), 1)])
            _, status, usage = os.wait4(process, 0)
            printed.seek(0)
            answer = printed.read()
        self.assertEqual(status, 0)
        self.assertEqual(json.loads(answer)["commands"],
                         [["Get-Content", "a.md"], ["gh", "pr", "create", "-F", "-"]])
        # macOS counts the peak in bytes, Linux in kilobytes.
        peak = usage.ru_maxrss / (2**20 if sys.platform == "darwin" else 2**10)
        self.assertLess(peak, PEAK_MEGABYTES)


if __name__ == "__main__":
    unittest.main()
