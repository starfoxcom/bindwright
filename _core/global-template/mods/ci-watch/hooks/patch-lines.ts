// Whether a patch of one file rewrites lines and nothing else: every run of removed lines is followed by as many added
// ones, each a rewrite `isRewrite` accepts of the removed line at its place, and at least one line changes. A patch
// that marks a missing line break at the end of the file is no.
export function onlyRewritesLines(patch: string, isRewrite: (old: string, next: string) => boolean): boolean {
  let removed: string[] = []
  let added = 0
  for (const line of patch.split('\n')) {
    const mark = line[0]
    if (mark === '-' && added > 0) return false
    if (mark === '-') removed.push(line.slice(1))
    else if (mark === '+' && added < removed.length && isRewrite(removed[added]!, line.slice(1))) added++
    else if (mark === '+' || mark === '\\' || added !== removed.length) return false
    else [removed, added] = [[], 0]
  }
  return added === removed.length && /^\+/m.test(patch)
}
