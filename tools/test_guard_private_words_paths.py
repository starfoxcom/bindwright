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
            ("Windows folder that ends in an even number of backslashes", "PowerShell",
             f"gh release create v1 'my dir\\\\' {PRIVATE_RELEASE}"),
            ("Windows folder and a name in variables with a slash between them", "PowerShell",
             f'$D = "C:\\my dir"; $N = "app.zip"; gh release create v1 "$D/$N" {PRIVATE_RELEASE}'),
            ("tag that opens with a variable and ends in capitals", "Bash",
             f'gh release edit "$TAG-RC1" {PRIVATE_RELEASE}'),
            ("title with a slash that opens with such a tag", "Bash",
             f'gh release create "$TAG-RC1" --title "$TAG-RC1 for Windows/Linux" {PRIVATE_RELEASE}'),
            ("title whose quotes split what looks like an option", "Bash",
             f"gh release create \"$TAG\" --title $TAG'-'R' for Windows/Linux' {PRIVATE_RELEASE}"),
            ("file in a folder whose name ends in such a tag", "Bash",
             f'gh release upload v1 "$NAME-RC1/app.zip" {PRIVATE_RELEASE}'),
            ("files with such a tag around a built number", "Bash",
             f'gh release upload v1 "$NAME-RC$N/app.zip" "$NAME"-"$V"RC1.zip "$NAME-${{V}}RC1/app.zip" '
             f"{PRIVATE_RELEASE}"),
            ("read of an address built from a variable with escaped quotes in its filter", "PowerShell",
             f"gh api \"repos/o/public-tool/issues/$N\" --jq 'select(.title | test(\\\"{WORD}\\\"))'"),
        )

    def unclear_rows(self):
        return (
            ("bash option split by a quote behind an empty variable", "Bash",
             f"gh release create v1 $E'-'Ro/public-tool {PRIVATE_RELEASE}"),
            ("bash option split by an escape behind an empty variable", "Bash",
             f"gh release create v1 $E\\-\\Ro/public-tool {PRIVATE_RELEASE}"),
            ("bash option split by double quotes behind an empty variable", "Bash",
             f'gh release create v1 $E"-"Ro/public-tool {PRIVATE_RELEASE}'),
            ("bash option split by double quotes and joined to a switch of the write", "Bash",
             f'gh pr merge 5 $E"-"mRo/public-tool -R o/private-tool --body {WORD}'),
            ("bash option split by double quotes with a slash from a variable", "Bash",
             f'X=/public-tool; gh release create v1 $E"-"Ro$X {PRIVATE_RELEASE}'),
            ("bash option split by double quotes around a variable", "Bash",
             f'gh release create v1 $E"-"$F"Ro/public-tool" {PRIVATE_RELEASE}'),
            ("bash option split from its repo by double quotes", "Bash",
             f'gh release create v1 $E-R"o"/public-tool {PRIVATE_RELEASE}'),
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
            ("title with a quoted part in its middle that takes in the repo", "PowerShell",
             f"gh release create v1 --title C:\\'my dir'\\ {PRIVATE_RELEASE}"),
            ("title that takes in the repo behind an empty variable", "PowerShell",
             f'$E = ""; gh release create v1 --title "my build\\$E" {PRIVATE_RELEASE}'),
            ("title in a variable that takes in the repo", "PowerShell",
             f"$D = 'C:\\my dir\\'; gh release create v1 --title \"$D\" {PRIVATE_RELEASE}"),
            ("title in a variable built behind an empty one", "PowerShell",
             f'$E = ""; $D = "my dir\\$E"; gh release create v1 --title "$D" {PRIVATE_RELEASE}'),
            ("title whose last backslash stands before a backtick", "PowerShell",
             f'gh release create v1 --title "my dir\\`$E" {PRIVATE_RELEASE}'),
            ("here-string that takes in the repo", "PowerShell",
             f"gh release create v1 --notes @'\n{WORD}: in C:\\my dir\\\n'@ -R o/private-tool"),
            ("here-string that takes in the repo behind an empty variable", "PowerShell",
             f'$E = ""; gh release create v1 --notes @"\n{WORD}: in C:\\my dir\\$E\n"@ -R o/private-tool'),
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
