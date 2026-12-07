"""Places a FindWright version against the range this Bindwright works with.

    check("2.8.1") -> {"version": "2.8.1", "min": "2.7.0", "below": "3.0.0", "position": "inside"}

Standard library only, Python 3.8+.
"""

import re

# The FindWright versions this release was built and tested against; the next major is the bound.
FINDWRIGHT_RANGE = {"min": "2.7.0", "below": "3.0.0"}

_VERSION = re.compile(r"v?(\d+)\.(\d+)\.(\d+)")


def _numbers(version):
    match = _VERSION.fullmatch(version)
    if match is None:
        raise ValueError("%r is not an x.y.z FindWright version" % version)
    return tuple(int(part) for part in match.groups())


def _text(numbers):
    return ".".join(str(part) for part in numbers)


def check(version):
    """Says whether `version` (x.y.z, with an optional leading v) is below, inside or above the range.

    Inside means min <= version < below. Raises ValueError when `version` is not x.y.z.
    """
    numbers = _numbers(version)
    low = _numbers(FINDWRIGHT_RANGE["min"])
    bound = _numbers(FINDWRIGHT_RANGE["below"])
    if numbers >= bound:
        position = "above"
    elif numbers >= low:
        position = "inside"
    else:
        position = "below"
    return {
        "version": _text(numbers),
        "min": FINDWRIGHT_RANGE["min"],
        "below": FINDWRIGHT_RANGE["below"],
        "position": position,
    }
