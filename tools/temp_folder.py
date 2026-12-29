"""The temp folder a Python test works in."""

import tempfile


def temp_folder(test):
    """The path of a new folder, deleted when `test` ends.

    The delete clears the read-only files git writes, which Windows refuses to remove as they are,
    and raises when anything stays behind, so a test that leaves its folder fails.
    """
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    return folder.name
