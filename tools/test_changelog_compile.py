"""Tests for tools/changelog_compile.py, which folds changelog fragments into a release section."""

import contextlib
import importlib.util
import io
import os
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "changelog_compile", os.path.join(ROOT, "tools", "changelog_compile.py"))
compile_changelog = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(compile_changelog)

FRAGMENTS = "changelog.d"
HEAD = "# Changelog\n\nIntro.\n\n"
UNRELEASED = "## [Unreleased]\n\n"
OLD = "## [v8.11.0] — 2026-12-07\n\n### Fixed\n\n- Old.\n"
NEW = "## [v8.12.0] — 2026-12-08\n\n"
README = "Not a fragment. It has no headings.\n"

# Each row: name, [Unreleased] body, fragments (file name -> text), version, date, exit code,
# CHANGELOG.md after the run (None: unchanged), fragment files left, and whether the file is CRLF.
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
    ("bad version exits 2", "", {"001.md": "### Added\n\n- New.\n"}, "8.12", "2026-12-08", 2,
     None, ["001.md", "README.md"], False),
    ("bad date exits 2", "", {"001.md": "### Added\n\n- New.\n"}, "v8.12.0", "2026-12-8", 2,
     None, ["001.md", "README.md"], False),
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


def run_row(unreleased, fragments, version, date, crlf):
    """Sets up a repo folder for one row, runs the compiler on it and returns what it left."""
    with tempfile.TemporaryDirectory() as root:
        changelog = HEAD + UNRELEASED + unreleased + OLD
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
        for name, unreleased, fragments, version, date, code, expected, leftover, crlf in ROWS:
            with self.subTest(name):
                actual_code, changelog, files, original = run_row(unreleased, fragments, version,
                                                                  date, crlf)
                self.assertEqual(actual_code, code)
                wanted = original if expected is None else as_file(expected, crlf)
                self.assertEqual(changelog, wanted)
                self.assertEqual(files, sorted(leftover))


if __name__ == "__main__":
    unittest.main()
