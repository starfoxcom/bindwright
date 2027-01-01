import type { RunnerState } from '../types'

const SEPARATORS = '-_.'
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/**
 * Parses the output of `gh api --paginate repos/<repo>/actions/runners` run with the jq filter
 * '.runners[] | [.name, .status, .busy] | @tsv':
 * one runner per line as `name<TAB>status<TAB>busy`. An offline runner is 'offline' whatever its busy field says.
 * Blank output is no runners; a line of another shape makes the whole result null.
 */
export function parseRunners(text: string): RunnerState[] | null {
  if (text.trim() === '') return []
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  const runners: RunnerState[] = []
  for (const line of lines) {
    const runner = parseRunnerLine(line)
    if (runner === null) return null
    runners.push(runner)
  }
  return runners
}

function parseRunnerLine(line: string): RunnerState | null {
  const fields = line.split('\t')
  if (fields.length !== 3) return null
  const [name = '', status = '', busy = ''] = fields
  if (name === '') return null
  if (status === 'offline') return { name, state: 'offline' }
  if (status !== 'online' || (busy !== 'true' && busy !== 'false')) return null
  return { name, state: busy === 'true' ? 'busy' : 'idle' }
}

/**
 * The runners of a set in row order: repo by repo, each repo's by name, case-insensitive, with digit runs
 * compared as numbers. The start all names of the set share is left out, cut only right after a '-', '_' or '.',
 * and never so far that a name would be empty or only a number, which would read as a count in the row.
 * A single runner keeps its whole name.
 */
export function orderRunners(repoRunners: RunnerState[][]): RunnerState[] {
  const sorted = repoRunners.flatMap(runners => [...runners].sort((a, b) => collator.compare(a.name, b.name)))
  const cut = sharedStartLength(sorted.map(runner => runner.name))
  return sorted.map(runner => ({ ...runner, name: runner.name.slice(cut) }))
}

/** The length of the longest shared start that ends right after a separator and leaves no name a bare number, or 0. */
function sharedStartLength(names: string[]): number {
  if (names.length < 2) return 0
  const lower = names.map(name => name.toLowerCase())
  const first = lower[0] ?? ''
  // Each name keeps at least one character after the cut.
  const limit = Math.min(...lower.map(name => name.length)) - 1
  let common = 0
  while (common < limit && lower.every(name => name[common] === first[common])) common++
  for (let cut = common; cut > 0; cut--) {
    const isBareNumberLeft = lower.some(name => /^\d+$/.test(name.slice(cut)))
    if (SEPARATORS.includes(first.charAt(cut - 1)) && !isBareNumberLeft) return cut
  }
  return 0
}
