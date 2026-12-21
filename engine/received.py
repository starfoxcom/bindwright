# Python twin of received.js: whether a repo's copy of a file already holds what changed between two
# template texts. Standard library only, Python 3.8+.

from collections import Counter


def holds_change(copy, older, newer):
    """See holdsChange in received.js: `copy` holds every line the change added and none it took out."""
    ours, before, after = (text.split("\n") for text in (copy, older, newer))
    in_ours, in_before, in_after = Counter(ours), Counter(before), Counter(after)
    changed = {line for line in [*before, *after] if in_before[line] != in_after[line]}
    if [line for line in before if line not in changed] != [line for line in after if line not in changed]:
        return False
    return all(in_ours[line] >= in_after[line] if in_after[line] > in_before[line]
               else in_ours[line] <= in_after[line] for line in changed)
