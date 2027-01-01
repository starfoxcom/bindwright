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
             f"gh release create v1 dist\\ 'my dir\\\\' {PRIVATE_RELEASE}"),
            ("Windows folder and a name in variables", "PowerShell",
             f'$D = "C:\\my dir"; $N = "app.zip"; gh release create v1 "$D\\$N" {PRIVATE_RELEASE}'),
            ("tag that opens with a variable and ends in capitals", "Bash",
             f'gh release edit "$TAG-RC1" {PRIVATE_RELEASE}'),
            ("title with a slash that opens with such a tag", "Bash",
             f'gh release create "$TAG-RC1" --title "$TAG-RC1 for Windows/Linux" {PRIVATE_RELEASE}'),
            ("title whose quotes split what looks like an option", "Bash",
             f"gh release create \"$TAG\" --title $TAG'-'R' for Windows/Linux' {PRIVATE_RELEASE}"),
            ("file in a folder whose name ends in such a tag", "Bash",
             f'gh release upload v1 "$NAME-RC1/app.zip" {PRIVATE_RELEASE}'),
            ("Windows title built from values that end in text", "PowerShell",
             f'$V = "my $N"; $T = "$env:TEMP\\$V"; gh release create v1 --title "$T" {PRIVATE_RELEASE}'),
            ("Windows title with quotes inside a command that ends in text", "PowerShell",
             f'$D = "my " + "dir"; gh release create v1 --title "$(Get-Date -Format "yyyy") $D" {PRIVATE_RELEASE}'),
            ("quoted title that ends in a backtick before a folder", "PowerShell",
             f"gh release create v1 --title 'Fix `parse`' dist\\ {PRIVATE_RELEASE}"),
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
            ("title in a variable built from another one that takes in the repo", "PowerShell",
             f'$D = "$env:TEMP\\my dir\\"; gh release create v1 --title "$D" {PRIVATE_RELEASE}'),
            ("title that takes in the repo behind $null", "PowerShell",
             f'$E = $null; gh release create v1 --title "my build\\$E" {PRIVATE_RELEASE}'),
            ("title that takes in the repo behind two empty variables", "PowerShell",
             f"$A = ''; $B = ''; gh release create v1 --title \"my dir\\$A$B\" {PRIVATE_RELEASE}"),
            ("here-string that takes in the repo", "PowerShell",
             f"gh release create v1 --notes @'\n{WORD}: in C:\\my dir\\\n'@ -R o/private-tool"),
            ("quoted title joined to its option that takes in the repo", "PowerShell",
             f'gh release create v1 --title="my dir\\" {PRIVATE_RELEASE}'),
            ("title with quotes inside a command that takes in the repo", "PowerShell",
             f'gh release create v1 --title "$(Get-Date -Format "yyyy") build\\" {PRIVATE_RELEASE}'),
            ("the same title in a variable", "PowerShell",
             f'$T = "$(Get-Date -Format "yyyy") build\\"; gh release create v1 --title $T {PRIVATE_RELEASE}'),
            ("title whose last backslash follows a backtick", "PowerShell",
             f'gh release create v1 --title "$V my dir`\\" {PRIVATE_RELEASE}'),
            ("title in a variable set again from a later one", "PowerShell",
             f"$D = ''; $S = 'my dir\\'; $D = $S; gh release create v1 --title $D {PRIVATE_RELEASE}"),
            ("title in a variable that is added to", "PowerShell",
             f"$D = 'my dir'; $D += '\\'; gh release create v1 --title $D {PRIVATE_RELEASE}"),
            ("title in a variable that is added to what it held before", "PowerShell",
             f'$env:PATH = "$env:PATH;C:\\my tools\\"; gh release create v1 --title "$env:PATH" {PRIVATE_RELEASE}'),
            ("title in a variable whose first use adds to it", "PowerShell",
             f"$D += ';C:\\tools\\'; gh release create v1 --title $D {PRIVATE_RELEASE}"),
            ("title in one of two variables set from each other", "PowerShell",
             f'$A = $B; $B = $A; gh release create v1 --title "$A\\my dir\\" {PRIVATE_RELEASE}'),
            ("title in a variable that is set only after it", "PowerShell",
             f'gh release create v1 --title "$D\\" {PRIVATE_RELEASE}; $D = "app"'),
            ("title in a variable with a type that is added to", "PowerShell",
             f"[string]$D = 'my dir'; $D += '\\'; gh release create v1 --title $D {PRIVATE_RELEASE}"),
            ("title behind an empty variable with a type", "PowerShell",
             f"[string]$E = ''; gh release create v1 --title \"my build\\$E\" {PRIVATE_RELEASE}"),
            ("title in a variable whose name stands in braces", "PowerShell",
             f"${{D}} = 'my dir\\'; gh release create v1 --title $D {PRIVATE_RELEASE}"),
            ("title in a variable that a loop sets", "PowerShell",
             f"foreach ($D in 'my dir\\', 'b') {{ gh release create v1 --title $D {PRIVATE_RELEASE} }}"),
            ("title behind $null that the line assigned to", "PowerShell",
             f'$null = New-Item dist; $E = $null; gh release create v1 --title "my build\\$E" {PRIVATE_RELEASE}'),
            ("title behind an empty variable inside a command", "PowerShell",
             f"$E = ''; gh release create v1 --title \"my build\\$(($E).Trim())\" {PRIVATE_RELEASE}"),
            ("title from a command that uses a variable", "PowerShell",
             f"$D = 'my dir\\'; gh release create v1 --title \"$($D)\" {PRIVATE_RELEASE}"),
            ("title of a bare and a quoted part that takes in the repo", "PowerShell",
             f"gh release create v1 --title dist\\'my x\\' {PRIVATE_RELEASE}"),
            ("title with a space behind a backtick that takes in the repo", "PowerShell",
             f"gh release create v1 --title my` dir\\ {PRIVATE_RELEASE}"),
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
