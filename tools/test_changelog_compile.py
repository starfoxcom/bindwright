"""Tests for the project template's .github/scripts/changelog_compile.py, which folds changelog
fragments into a release section."""

import contextlib
import importlib.util
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "changelog_compile",
    os.path.join(ROOT, "_core", "project-template", ".github", "scripts", "changelog_compile.py"))
compile_changelog = importlib.util.module_from_spec(_spec)
# No __pycache__ beside the template script: the engine would list it as a template file.
with mock.patch.object(sys, "dont_write_bytecode", True):
    _spec.loader.exec_module(compile_changelog)

FRAGMENTS = "changelog.d"
HEAD = "# Changelog\n\nIntro.\n\n"
UNRELEASED = "## [Unreleased]\n\n"
OLD = "## [v8.11.0] — 2026-12-07\n\n### Fixed\n\n- Old.\n"
PLAIN_OLD = "## [8.11.0] - 2026-12-07\n\n### Fixed\n\n- Old.\n"
NEW = "## [v8.12.0] — 2026-12-08\n\n"
README = "Not a fragment. It has no headings.\n"

# Each row: name, [Unreleased] body, fragments (file name -> text), version, date, exit code,
# CHANGELOG.md after the run (None: unchanged), fragment files left, whether the file is CRLF,
# and optionally the text kept below [Unreleased] (OLD when the row has no tenth field).
ROWS = [
    ("fragments only", "", {"001.md": "### Added\n\n- New one (#1).\n"}, "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + NEW + "### Added\n\n- New one (#1).\n\n" + OLD, ["README.md"], False),
    ("version without v", "", {"001.md": "### Added\n\n- New one (#1).\n"}, "8.12.0",
     "2026-12-08", 0,
     HEAD + UNRELEASED + NEW + "### Added\n\n- New one (#1).\n\n" + OLD, ["README.md"], False),
    ("existing bullets first under one heading", "### Fixed\n\n- Existing.\n\n",
     {"001.md": "### Fixed\n\n- Fragment.\n"}, "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + NEW + "### Fixed\n\n- Existing.\n- Fragment.\n\n" + OLD,
     ["README.md"], False),
    ("heading order fixed, bullets in file-name order", "",
     {"b.md": "### Fixed\n\n- Second.\n",
      "a.md": "### Security\n\n- Sec.\n\n### Fixed\n\n- First.\n\n### Breaking\n\n- Breaks.\n"},
     "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + NEW + "### Breaking\n\n- Breaks.\n\n### Fixed\n\n- First.\n- Second.\n\n"
     "### Security\n\n- Sec.\n\n" + OLD, ["README.md"], False),
    ("continuation lines stay with their bullet", "",
     {"001.md": "### Changed\n\n- Long entry that\n  continues here.\n\n- Short one.\n"},
     "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + NEW
     + "### Changed\n\n- Long entry that\n  continues here.\n- Short one.\n\n" + OLD,
     ["README.md"], False),
    ("a second paragraph, a code block and a hard break keep their layout", "",
     {"001.md": "### Changed\n\n- First, with a break  \n  after it.\n\n  Second paragraph.\n\n"
                "  ```\n  a\n\n  b\n  ```\n\n- Next.\n"},
     "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + NEW
     + "### Changed\n\n- First, with a break  \n  after it.\n\n  Second paragraph.\n\n"
     + "  ```\n  a\n\n  b\n  ```\n- Next.\n\n" + OLD,
     ["README.md"], False),
    ("pointer prose stays in [Unreleased]",
     "Older notes are in [the archive](docs/archive.md).\n\n### Fixed\n\n- Existing.\n\n",
     {"001.md": "### Added\n\n- New.\n"}, "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + "Older notes are in [the archive](docs/archive.md).\n\n" + NEW
     + "### Added\n\n- New.\n\n### Fixed\n\n- Existing.\n\n" + OLD, ["README.md"], False),
    ("README.md ignored and kept", "", {"001.md": "### Added\n\n- New.\n"}, "v8.12.0", "2026-12-08",
     0, HEAD + UNRELEASED + NEW + "### Added\n\n- New.\n\n" + OLD, ["README.md"], False),
    ("CRLF file stays CRLF", "### Fixed\n\n- Existing.\n\n", {"001.md": "### Added\n\n- New.\n"},
     "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + NEW + "### Added\n\n- New.\n\n### Fixed\n\n- Existing.\n\n" + OLD,
     ["README.md"], True),
    ("unknown heading refused, nothing changed", "",
     {"001.md": "### Added\n\n- Fine.\n", "002.md": "### Docs\n\n- Bad.\n"}, "v8.12.0",
     "2026-12-08", 1, None, ["001.md", "002.md", "README.md"], False),
    ("text before first heading refused, nothing changed", "",
     {"001.md": "Stray text.\n\n### Added\n\n- New.\n", "002.md": "### Added\n\n- Fine.\n"},
     "v8.12.0", "2026-12-08", 1, None, ["001.md", "002.md", "README.md"], False),
    ("nothing to compile refused", "", {}, "v8.12.0", "2026-12-08", 1, None, ["README.md"], False),
    ("version already in the changelog refused", "", {"001.md": "### Added\n\n- New.\n"},
     "v8.11.0", "2026-12-08", 1, None, ["001.md", "README.md"], False),
    ("bad version exits 2", "", {"001.md": "### Added\n\n- New.\n"}, "8.12.0 beta", "2026-12-08",
     2, None, ["001.md", "README.md"], False),
    ("bad date exits 2", "", {"001.md": "### Added\n\n- New.\n"}, "v8.12.0", "2026-12-8", 2,
     None, ["001.md", "README.md"], False),
    ("deprecated lands between changed and removed", "",
     {"001.md": "### Removed\n\n- Gone.\n\n### Deprecated\n\n- Soon gone.\n"}, "v8.12.0",
     "2026-12-08", 0,
     HEAD + UNRELEASED + NEW + "### Deprecated\n\n- Soon gone.\n\n### Removed\n\n- Gone.\n\n" + OLD,
     ["README.md"], False),
    ("template shape: the --- rule and notes stay below the new section",
     "### Added\n\n- Pending.\n\n---\n\n## How to maintain this file\n\n- Notes stay.\n",
     {"001.md": "### Changed\n\n- Changed.\n"}, "1.0.0", "2026-12-08", 0,
     HEAD + UNRELEASED + "## [1.0.0] - 2026-12-08\n\n### Added\n\n- Pending.\n\n### Changed\n\n"
     "- Changed.\n\n---\n\n## How to maintain this file\n\n- Notes stay.\n",
     ["README.md"], False, ""),
    ("earlier release without v, version with v: written without v", "",
     {"001.md": "### Added\n\n- New.\n"}, "v8.12.0", "2026-12-08", 0,
     HEAD + UNRELEASED + "## [8.12.0] - 2026-12-08\n\n### Added\n\n- New.\n\n" + PLAIN_OLD,
     ["README.md"], False, PLAIN_OLD),
    ("existing 8.12.0 section refuses v8.12.0, nothing changed", "",
     {"001.md": "### Added\n\n- New.\n"}, "v8.12.0", "2026-12-08", 1, None,
     ["001.md", "README.md"], False, "## [8.12.0] - 2026-12-07\n\n### Fixed\n\n- Old.\n"),
    ("calendar version with no earlier release", "", {"001.md": "### Added\n\n- New.\n"},
     "2026.12.1", "2026-12-08", 0,
     HEAD + UNRELEASED + "## [2026.12.1] - 2026-12-08\n\n### Added\n\n- New.\n",
     ["README.md"], False, ""),
    ("build metadata left out of the heading", "", {"001.md": "### Added\n\n- New.\n"},
     "1.4.0+build.5", "2026-12-08", 0,
     HEAD + UNRELEASED + "## [1.4.0] - 2026-12-08\n\n### Added\n\n- New.\n",
     ["README.md"], False, ""),
    ("build metadata duplicate refused, nothing changed", "",
     {"001.md": "### Added\n\n- New.\n"}, "1.4.0+build.6", "2026-12-08", 1, None,
     ["001.md", "README.md"], False, "## [1.4.0] - 2026-12-07\n\n### Fixed\n\n- Old.\n"),
    ("a --- rule with entries after it refused, nothing changed",
     "### Added\n\n- Added.\n\n---\n\n### Fixed\n\n- Fixed.\n\n",
     {"001.md": "### Changed\n\n- Changed.\n"}, "1.1.0", "2026-12-08", 1, None,
     ["001.md", "README.md"], False, "## [1.0.0] - 2026-12-01\n\n### Fixed\n\n- Old.\n"),
]


def as_file(text, crlf):
    """The text as it is stored: CRLF line endings when `crlf` is set."""
    return text.replace("\n", "\r\n") if crlf else text


def write(path, text):
    with open(path, "wb") as handle:
        handle.write(text.encode("utf-8"))


def read(path):
    with open(path, "rb") as handle:
        return handle.read().decode("utf-8")


def run_row(unreleased, fragments, version, date, crlf, tail):
    """Sets up a repo folder for one row, runs the compiler on it and returns what it left."""
    with tempfile.TemporaryDirectory() as root:
        changelog = HEAD + UNRELEASED + unreleased + tail
        write(os.path.join(root, "CHANGELOG.md"), as_file(changelog, crlf))
        folder = os.path.join(root, FRAGMENTS)
        os.mkdir(folder)
        for name, text in {"README.md": README, **fragments}.items():
            write(os.path.join(folder, name), text)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            code = compile_changelog.main([version, date, "--root", root])
        return (code, read(os.path.join(root, "CHANGELOG.md")), sorted(os.listdir(folder)),
                as_file(changelog, crlf))


class CompileChangelogTest(unittest.TestCase):
    def test_rows(self):
        for row in ROWS:
            name, unreleased, fragments, version, date, code, expected, leftover, crlf = row[:9]
            tail = row[9] if len(row) > 9 else OLD
            with self.subTest(name):
                actual_code, changelog, files, original = run_row(unreleased, fragments, version,
                                                                  date, crlf, tail)
                self.assertEqual(actual_code, code)
                wanted = original if expected is None else as_file(expected, crlf)
                self.assertEqual(changelog, wanted)
                self.assertEqual(files, sorted(leftover))

    def test_description_opens_the_release_section(self):
        rows = [
            ("written under the heading", ["--description", " Adds a page. "], 0,
             HEAD + UNRELEASED + NEW + "Adds a page.\n\n### Added\n\n- New.\n\n" + OLD),
            ("empty refused, nothing changed", ["--description", "  "], 1, None),
            ("two lines refused, nothing changed", ["--description", "One.\nTwo."], 1, None),
            ("a number opening a sentence kept", ["--description", "3 new commands."], 0,
             HEAD + UNRELEASED + NEW + "3 new commands.\n\n### Added\n\n- New.\n\n" + OLD),
            ("a link opening a sentence kept", ["--description", "[Guides](https://e.com) added."], 0,
             HEAD + UNRELEASED + NEW + "[Guides](https://e.com) added.\n\n### Added\n\n- New.\n\n" + OLD),
        ]
        # Every Markdown block a line can open, which the section's readers would take for structure,
        # and the definitions Markdown does not show where they stand.
        for opening in ("## [9.0.0] x", "### Added", "- x", "* x", "+ x", "1. x", "2) x", "> x",
                        "| x |", "<b>x</b>", "```x", "~~~x", "---", "___", "=== x",
                        "[x]: https://e.com", "[x\\]y]: https://e.com", "[^1]: x"):
            rows.append(("block syntax refused: " + opening, ["--description=" + opening], 1, None))
        for name, extra, code, expected in rows:
            with self.subTest(name), tempfile.TemporaryDirectory() as root:
                original = HEAD + UNRELEASED + OLD
                write(os.path.join(root, "CHANGELOG.md"), original)
                os.mkdir(os.path.join(root, FRAGMENTS))
                write(os.path.join(root, FRAGMENTS, "001.md"), "### Added\n\n- New.\n")
                with contextlib.redirect_stdout(io.StringIO()), \
                        contextlib.redirect_stderr(io.StringIO()):
                    actual = compile_changelog.main(["v8.12.0", "2026-12-08", "--root", root,
                                                     *extra])
                self.assertEqual(actual, code)
                self.assertEqual(read(os.path.join(root, "CHANGELOG.md")),
                                 original if expected is None else expected)

    def test_refusal_names_the_changelog_line(self):
        # HEAD fills lines 1-4, [Unreleased] is line 5, so the prose sits on 7 and ### Docs on 9.
        with tempfile.TemporaryDirectory() as root:
            write(os.path.join(root, "CHANGELOG.md"),
                  HEAD + UNRELEASED + "Some prose.\n\n### Docs\n\n- Bad.\n\n" + OLD)
            errors = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(errors):
                code = compile_changelog.main(["v8.12.0", "2026-12-08", "--root", root])
        self.assertEqual(code, 1)
        self.assertIn("CHANGELOG.md line 9: unknown heading '### Docs'", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
