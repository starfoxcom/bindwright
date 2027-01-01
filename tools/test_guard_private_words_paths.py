"""Tests for how the private-words guard reads the file paths of a write in each shell.

A path with a backslash is plain text in PowerShell and is not in bash. Run from the repo root:
python tools/test_guard_private_words_paths.py
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_guard_private_words import TwoRepos, WORD  # noqa: E402

PRIVATE_RELEASE = f"-R o/private-tool --notes {WORD}"


class PathsOfAPrivateRelease(TwoRepos):
    """Each row is (name, tool, command)."""

    def readable_rows(self):
        return (
            ("Windows files by a pattern", "PowerShell",
             f"gh release create v1 .\\dist\\*.zip {PRIVATE_RELEASE}"),
            ("Windows file with a variable and a label", "PowerShell",
             f'gh release upload v1 "dist\\app-$V.zip#{WORD}" -R o/private-tool'),
            ("Windows file in a folder a variable names", "PowerShell",
             f'gh release create v1 "$env:TEMP\\app.zip" {PRIVATE_RELEASE}'),
            ("Windows words with a backslash that take in nothing", "PowerShell",
             f"$N = 'app.zip'; $S = 'C:\\out\\'; gh release create v1 dist\\ 'my dir\\\\' \"my dir\\$N\" \"$S\" "
             f"{PRIVATE_RELEASE}"),
            ("tag that opens with a variable and ends in capitals", "Bash",
             f'gh release edit "$TAG-RC1" {PRIVATE_RELEASE}'),
        )

    def unclear_rows(self):
        return (
            ("bash option split by a quote behind an empty variable", "Bash",
             f"gh release create v1 $E'-'Ro/public-tool {PRIVATE_RELEASE}"),
            ("bash option split by an escape behind an empty variable", "Bash",
             f"gh release create v1 $E\\-\\Ro/public-tool {PRIVATE_RELEASE}"),
            ("bash option split by double quotes behind an empty variable", "Bash",
             f'gh release create v1 $E"-"Ro/public-tool {PRIVATE_RELEASE}'),
            ("long bash option split by double quotes behind an empty variable", "Bash",
             f'gh release create v1 $E--re"po"=o/public-tool {PRIVATE_RELEASE}'),
            ("bash option printed from an escape", "Bash",
             f"gh release create v1 $(printf '\\055Ro/public-tool') {PRIVATE_RELEASE}"),
            ("PowerShell option printed from an escape", "PowerShell",
             f"gh release create v1 $(printf '\\055Ro/public-tool') {PRIVATE_RELEASE}"),
            ("quoted folder that ends in a backslash and takes in the repo", "PowerShell",
             f'gh release create v1 "$D\\" {PRIVATE_RELEASE}'),
            ("bare folder that ends in a backslash and takes in the repo", "PowerShell",
             f"gh release create v1 dist-$V\\ {PRIVATE_RELEASE}"),
            ("folder in plain text with a space that takes in the repo", "PowerShell",
             f"gh release create v1 'my dir\\' {PRIVATE_RELEASE}"),
            ("title that takes in the repo behind an empty variable", "PowerShell",
             f'$E = ""; gh release create v1 --title "my build\\$E" {PRIVATE_RELEASE}'),
            ("title in a variable that takes in the repo", "PowerShell",
             f"$D = 'C:\\my dir\\'; gh release create v1 --title \"$D\" {PRIVATE_RELEASE}"),
            ("label that takes in the repo behind an empty variable", "PowerShell",
             f'$E = ""; gh release create v1 "app.zip#my build\\$E" {PRIVATE_RELEASE}'),
        )

    def test_a_path_that_is_plain_text_in_its_shell_leaves_the_repo_clear(self):
        for name, tool, command in self.readable_rows():
            with self.subTest(name):
                self.assertIsNone(self.refused(self.shell(command, tool)))

    def test_a_word_that_may_change_the_repo_leaves_it_unclear(self):
        for name, tool, command in self.unclear_rows():
            with self.subTest(name):
                self.assertIn("not clear which repo", self.refused(self.shell(command, tool)) or "")


if __name__ == "__main__":
    unittest.main()
