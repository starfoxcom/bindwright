import type { EngineInterface } from 'claude-code'

import { isDocEdit, jsonStrings, keptText, type Listed, type ReadText, RECORD, readAt } from './bind-reads'
import { gatedBranches } from './nothing-new'

// Whether a PR lands files a bind record holds back for a later PR: the update wrote each one's exact text there, and
// the PR changes those files, each to that text, and otherwise only edits Markdown docs in place, as the update asks
// for a doc that names what a held file changes. The record is the base's, or that of another branch whose rules
// require a pull request, as the branch an update landed on before its workflow edits go to the default branch; the
// PR can write neither.

// The paths the record holds back, one JSON string a line.
const HELD_PATHS = '.held // {} | keys[] | tojson'

// A held file is one path, added or modified; a rename or a removal is never held.
const isHeldShape = ({ paths, status }: Listed) => paths.length === 1 && (status === 'modified' || status === 'added')

// The paths the record at `recordTip` holds back, or undefined when the record cannot be read.
async function heldPaths($: EngineInterface, repo: string, recordTip: string): Promise<Set<string> | undefined> {
  const lines = await readAt($, repo, RECORD, recordTip, HELD_PATHS)
  const paths = lines === undefined ? undefined : jsonStrings(lines === '' ? [] : lines.split('\n'))
  return paths && new Set(paths)
}

// Whether `listed` holds at least one file the record at `recordTip` holds back, each such file changed to exactly the
// held text, and every other file is a Markdown doc edited in place.
async function holdsEveryFile(
  $: EngineInterface,
  repo: string,
  recordTip: string,
  textOf: ReadText,
  listed: readonly Listed[],
): Promise<boolean> {
  const held = await heldPaths($, repo, recordTip)
  if (held === undefined) return false
  const heldFiles = listed.filter(({ paths }) => held.has(paths[0]!))
  if (heldFiles.length === 0 || !listed.every(file => heldFiles.includes(file) || isDocEdit(file))) return false
  for (const file of heldFiles) {
    const text = await keptText($, repo, { key: 'held', recordTip }, file.paths[0]!)
    if (text === undefined || (await textOf(file)) !== text) return false
  }
  return true
}

/** A PR's base branch with its tip on GitHub, and its head branch. */
export type PrBranches = { base: string; baseTip: string; head: string }

/**
 * Whether `test` accepts the tip of a branch whose bind record the PR cannot write: the base's, or else that of another
 * branch of `repo` whose rules require a pull request, neither `base` nor `head`.
 */
export async function someRecordTip(
  $: EngineInterface, repo: string, { base, baseTip, head }: PrBranches, test: (tip: string) => Promise<boolean>,
): Promise<boolean> {
  if (await test(baseTip)) return true
  for (const other of await gatedBranches($, repo, head)) {
    if (other.name.toLowerCase() !== base.toLowerCase() && (await test(other.sha))) return true
  }
  return false
}

/**
 * Whether `listed`, the PR's changes past its base, names at least one file a bind record the PR cannot write holds
 * back, every such file changed to exactly the held text `textOf` reads at the head, and no other file changed but
 * Markdown docs edited in place. An empty list is no.
 */
export async function landsHeldFiles(
  $: EngineInterface, repo: string, branches: PrBranches, textOf: ReadText, listed: readonly Listed[],
): Promise<boolean> {
  if (listed.length === 0 || !listed.every(isHeldShape)) return false
  return someRecordTip($, repo, branches, tip => holdsEveryFile($, repo, tip, textOf, listed))
}
