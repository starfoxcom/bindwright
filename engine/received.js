// Whether a repo's copy of a file already holds what changed between two template texts, read from
// the copy's own lines, as GNU patch tells an applied patch from the file it would change. The
// Python twin is received.py.

function lineCounts(lines) {
  const counts = new Map();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

/**
 * True when `copy` holds the change from `older` to `newer`: every line the change added is in it,
 * and no line the change took out is. A copy with a part of the change, and a change that also
 * moves lines, which a copy's lines cannot show, are false.
 */
export function holdsChange(copy, older, newer) {
  const [ours, before, after] = [copy, older, newer].map((text) => text.split("\n"));
  const [inOurs, inBefore, inAfter] = [ours, before, after].map(lineCounts);
  const count = (counts, line) => counts.get(line) ?? 0;
  const changed = new Set([...before, ...after].filter((line) => count(inBefore, line) !== count(inAfter, line)));
  const [stayedBefore, stayedAfter] = [before, after].map((lines) => lines.filter((line) => !changed.has(line)));
  if (stayedBefore.some((line, i) => line !== stayedAfter[i])) return false;
  return [...changed].every((line) => {
    const added = count(inAfter, line) > count(inBefore, line);
    return added ? count(inOurs, line) >= count(inAfter, line) : count(inOurs, line) <= count(inAfter, line);
  });
}
