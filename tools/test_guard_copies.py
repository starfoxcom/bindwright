"""Every guard carries the path helpers exactly as tools/guard_paths.py holds them.

tools/sync_guard_paths.py writes them into each guard; this test fails when a copy
was edited by hand, or the source changed and the guards were not synced.
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sync_guard_paths as sync  # noqa: E402


class GuardCopies(unittest.TestCase):
    def test_every_guard_carries_the_helpers_from_the_source(self):
        for path in sync.GUARDS:
            with self.subTest(guard=path):
                text = sync.read(path)
                self.assertEqual(sync.synced(text, path), text)

    def test_a_guard_that_would_replace_or_repeat_its_helpers_is_refused(self):
        path = sync.GUARDS[0]
        text = sync.read(path)
        cases = {
            "a helper defined again after the block": text + "\n\ndef trusted_folders(session):\n    return []\n",
            "a second block": text + "\n\n" + sync.block(),
        }
        for name, changed in cases.items():
            with self.subTest(name):
                with self.assertRaises(SystemExit):
                    sync.synced(changed, path)


if __name__ == "__main__":
    unittest.main()
