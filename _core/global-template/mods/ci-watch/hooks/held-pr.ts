import type { EngineInterface } from 'claude-code'

import { isDocEdit, jsonStrings, type Listed, listedText, RECORD, readAt } from './bind-reads'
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

// Whether the head's file the PR lists holds exactly the text the record at `recordTip` holds back for its path.
async function isHeldText(
  $: EngineInterface,
  repo: string,
  recordTip: string,
  headTip: string,
  file: Listed,
): Promise<boolean> {
  const held = await readAt($, repo, RECORD, recordTip, `.held[${JSON.stringify(file.paths[0])}] | tojson`)
  const [heldText] = (held === undefined ? undefined : jsonStrings([held])) ?? []
  return heldText !== undefined && (await listedText($, repo, headTip, file)) === heldText
}

// Whether `listed` holds at least one file the record at `recordTip` holds back, each such file changed to exactly the
// held text, and every other file is a Markdown doc edited in place.
async function holdsEveryFile(
  $: EngineInterface,
  repo: string,
  recordTip: string,
  headTip: string,
  listed: readonly Listed[],
): Promise<boolean> {
  const held = await heldPaths($, repo, recordTip)
  if (held === undefined) return false
  const heldFiles = listed.filter(({ paths }) => held.has(paths[0]!))
  if (heldFiles.length === 0 || !listed.every(file => heldFiles.includes(file) || isDocEdit(file))) return false
  for (const file of heldFiles) {
    if (!(await isHeldText($, repo, recordTip, headTip, file))) return false
  }
  return true
}

/**
 * Whether `listed` names at least one file a bind record holds back, every such file changed to exactly the held text,
 * and no other file changed but Markdown docs edited in place: the record of the base at `baseTip`, or else of
 * another branch of `repo` whose rules require a pull request, neither `base` nor `head`. `listed` is the PR's
 * changes past the base, and an empty list is no.
 */
export async function landsHeldFiles(
  $: EngineInterface,
  repo: string,
  { base, baseTip, head, headTip }: { base: string; baseTip: string; head: string; headTip: string },
  listed: readonly Listed[],
): Promise<boolean> {
  if (listed.length === 0 || !listed.every(isHeldShape)) return false
  if (await holdsEveryFile($, repo, baseTip, headTip, listed)) return true
  for (const other of await gatedBranches($, repo, head)) {
    if (other.name.toLowerCase() === base.toLowerCase()) continue
    if (await holdsEveryFile($, repo, other.sha, headTip, listed)) return true
  }
  return false
}
