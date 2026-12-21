import type { EngineInterface } from 'claude-code'

import {
  isDocEdit, isKeptText, jsonStrings, type Listed, listedText, type ReadText, RECORD, readAt,
} from './bind-reads'
import { gitIn } from './branch'
import { gatedBranches, requiresPullRequest } from './nothing-new'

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
    if (!(await isKeptText($, repo, { key: 'held', recordTip, textOf }, file))) return false
  }
  return true
}

/** A PR's base branch with its tip on GitHub, and its head branch. */
type PrBranches = { base: string; baseTip: string; head: string }

// Whether a record a PR cannot write holds back at least one file of `listed`, the PR's changes past its base, and
// `holdsEveryFile` for that record: the base's, or else that of another branch of `repo` whose rules require a pull
// request, neither `base` nor `head`.
async function isHeldList(
  $: EngineInterface, repo: string, { base, baseTip, head }: PrBranches, textOf: ReadText, listed: readonly Listed[],
): Promise<boolean> {
  if (listed.length === 0 || !listed.every(isHeldShape)) return false
  if (await holdsEveryFile($, repo, baseTip, textOf, listed)) return true
  for (const other of await gatedBranches($, repo, head)) {
    if (other.name.toLowerCase() === base.toLowerCase()) continue
    if (await holdsEveryFile($, repo, other.sha, textOf, listed)) return true
  }
  return false
}

/**
 * Whether `listed` names at least one file a bind record holds back, every such file changed to exactly the held text
 * at `headTip` on GitHub, and no other file changed but Markdown docs edited in place. `listed` is the PR's changes
 * past the base, and an empty list is no.
 */
export async function landsHeldFiles(
  $: EngineInterface,
  repo: string,
  { headTip, ...branches }: PrBranches & { headTip: string },
  listed: readonly Listed[],
): Promise<boolean> {
  return isHeldList($, repo, branches, file => listedText($, repo, headTip, file), listed)
}

// A regular file git's raw diff lists as added or modified: its blob, how it changed, and its path.
const RAW_LINE = /^:\d{6} 100(?:644|755) [0-9a-f]+ ([0-9a-f]{40,64}) ([AM])\t(.+)$/

// The files `tip` changes past `baseTip` in the session's clone, or undefined when git cannot say or any of them is
// not a regular file added or modified.
async function filesPast($: EngineInterface, baseTip: string, tip: string): Promise<Listed[] | undefined> {
  const options = ['-r', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none']
  const diff = await gitIn($, undefined, ['diff-tree', ...options, baseTip, tip, '--'])
  if (diff.exitCode !== 0) return undefined
  const listed: Listed[] = []
  for (const line of diff.out.split(/\r?\n/).filter(text => text !== '')) {
    const [, sha, letter, path] = RAW_LINE.exec(line) ?? []
    if (sha === undefined || path === undefined) return undefined
    listed.push({ paths: [path], status: letter === 'A' ? 'added' : 'modified', sha })
  }
  return listed
}

// The text of a file's blob in the session's clone, or undefined when it is not there or is not UTF-8, which reads as
// U+FFFD.
async function blobText($: EngineInterface, { sha }: Listed): Promise<string | undefined> {
  const blob = await gitIn($, undefined, ['cat-file', 'blob', sha ?? ''], { isTrimmed: false })
  return blob.exitCode === 0 && !blob.out.includes('\uFFFD') ? blob.out : undefined
}

/**
 * Whether a PR whose head becomes the local commit `tip` changes only what `landsHeldFiles` covers. GitHub does not
 * hold that commit before the push, so its files are read from the session's clone, and the bind records from GitHub.
 * The base's rules must require a pull request, and `tip` must contain the base's tip, as for a PR that opens.
 */
export async function pushLandsHeldFiles(
  $: EngineInterface, repo: string, branches: PrBranches, tip: string,
): Promise<boolean> {
  const contains = await gitIn($, undefined, ['merge-base', '--is-ancestor', branches.baseTip, tip])
  const listed = contains.exitCode === 0 ? await filesPast($, branches.baseTip, tip) : undefined
  if (listed === undefined || !(await requiresPullRequest($, repo, branches.base))) return false
  return isHeldList($, repo, branches, file => blobText($, file), listed)
}
