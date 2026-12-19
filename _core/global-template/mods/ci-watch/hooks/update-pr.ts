import type { EngineInterface } from 'claude-code'

import {
  isAfter,
  isDocEdit,
  jsonLines,
  jsonStrings,
  listedText,
  PIN,
  pinAt,
  RECORD,
  readAt,
  versionAt,
} from './bind-reads'
import { landsHeldFiles } from './held-pr'
import { landsMarketplacePin } from './marketplace-pin'
import { ghApi, requiresPullRequest, tipOf } from './nothing-new'
import { landsPublishedPin, releaseDigests } from './pin-pr'

// Whether a PR takes the research off the files of a Bindwright update, by one of four exemptions, each a clean yes
// or no. Files a bind record holds back, the base's or another branch's that requires a pull request, each changed to
// its held text, beside any Markdown docs edited in place (held-pr.ts). A helper pin moved to a published release,
// the only file changed (pin-pr.ts). A marketplace's pin of one plugin moved to a later release, the only change
// (marketplace-pin.ts). The rest of an update whose pin the base already holds: the head's bind record moves forward
// to the version the base's pin names, or to a published release when the base has no pin, and every path the PR
// changes is the bind record or a file the base's record names, a Markdown doc or the bind's answers or owned list
// (.bindwright/project.json, .bindwright/owned) edited in place, or a project file whose only change swaps a workflow
// pin that a recorded workflow file of the same PR swaps, as when a doc names it, or a file it adds with exactly the
// text the head's record keeps for it, as the release wrote it. The base requires a pull request, so its files went
// through one; the head holds the base's tip. Any answer that is not a clean yes is no, so an update that adds a file
// of its own, or changes an added file after the update wrote it, keeps the research.

// GitHub's compare lists at most this many files, so a list this long may be cut.
const MAX_FILES = 300

/**
 * A file the PR changes: its path and a rename's old path, GitHub's status, the id of its blob at the head (null
 * where GitHub lists none), and its patch, null where GitHub has none or it was not asked for.
 */
export type ChangedFile = { paths: string[]; status: string; sha: string | null; patch: string | null }

const isListedFile = (file: unknown): file is Omit<ChangedFile, 'patch'> => {
  const { paths, status, sha } = (file ?? {}) as Partial<ChangedFile>
  const isPaths = Array.isArray(paths) && paths.length > 0 && paths.every(path => typeof path === 'string')
  return isPaths && typeof status === 'string' && (sha === null || typeof sha === 'string')
}

/**
 * The files the head changes since it left the base, without their patches, when GitHub listed every file and, unless
 * `mayBeBehind`, the head holds the base's tip. Undefined otherwise.
 */
export async function changedFiles(
  $: EngineInterface,
  compare: string,
  mayBeBehind = false,
): Promise<ChangedFile[] | undefined> {
  const summary = String.raw`"\(.status) \(.behind_by) \(.files | length)"`
  const jq = `${summary}, (.files[] | {paths: [.filename, .previous_filename // empty], status, sha} | tojson)`
  const text = await ghApi($, compare, jq)
  const [header = '', ...lines] = (text ?? '').split('\n')
  const counts = (mayBeBehind ? /^(?:ahead 0|diverged \d+) (\d+)$/ : /^ahead 0 (\d+)$/).exec(header)
  if (!counts || Number(counts[1]) >= MAX_FILES || lines.length !== Number(counts[1])) return undefined
  const files = jsonLines(lines)
  return files?.every(isListedFile) ? files.map(file => ({ ...file, patch: null })) : undefined
}

/**
 * The files with GitHub's patch filled in for each one `isWanted` names, asked for by name so a large update's
 * answer holds only those. Undefined when the answer misses a wanted file or cannot be read.
 */
async function withPatches(
  $: EngineInterface,
  compare: string,
  files: readonly ChangedFile[],
  isWanted: (file: ChangedFile) => boolean,
): Promise<ChangedFile[] | undefined> {
  const names = files.filter(isWanted).map(file => file.paths[0]!)
  if (names.length === 0) return [...files]
  // A JSON string is a jq string literal: both escape the same characters, and JSON writes no `\(`.
  const wanted = names.map(name => `.filename == ${JSON.stringify(name)}`).join(' or ')
  const text = await ghApi($, compare, `.files[] | select(${wanted}) | [.filename, (.patch // null)] | tojson`)
  const rows = text === undefined ? undefined : jsonLines(text === '' ? [] : text.split('\n'))
  const isRow = (row: unknown): row is [string, string | null] =>
    Array.isArray(row) && typeof row[0] === 'string' && (row[1] === null || typeof row[1] === 'string')
  if (!rows?.every(isRow)) return undefined
  const patches = new Map(rows)
  if (names.some(name => !patches.has(name))) return undefined
  return files.map(file => (isWanted(file) ? { ...file, patch: patches.get(file.paths[0]!) ?? null } : file))
}

// The paths the base's bind record names, or undefined.
async function recordedPaths($: EngineInterface, repo: string, sha: string): Promise<Set<string> | undefined> {
  const text = await readAt($, repo, RECORD, sha, '.files | keys[] | tojson')
  const paths = text === undefined ? undefined : jsonStrings(text === '' ? [] : text.split('\n'))
  return paths && new Set(paths)
}

// Whether a path is a workflow file the base's bind record names.
const isRecordedWorkflow = (recorded: ReadonlySet<string>) => (path: string) =>
  recorded.has(path) && path.startsWith('.github/workflows/')

// A `uses:` line of a workflow patch, removed or added: the action and the ref after its `@`.
const USES = /^([-+])\s*(?:-\s+)?uses:\s*["']?([^\s"'@]+)@([^\s"'#]+)/

/**
 * The pins the PR's workflow files swap, as each old text and its new one: for an action whose `uses:` lines in a
 * recorded file under `.github/workflows/` lose exactly one ref and gain exactly one other, `<action>@<old>` becomes
 * `<action>@<new>`, and the old ref alone becomes the new one, unless two actions move that ref to different ones.
 */
function pinSwaps(files: readonly ChangedFile[], recorded: ReadonlySet<string>): Map<string, string> {
  const refs = new Map<string, { '-': Set<string>; '+': Set<string> }>()
  for (const { paths, patch } of files) {
    if (!paths.every(isRecordedWorkflow(recorded))) continue
    for (const line of (patch ?? '').split('\n')) {
      const [, side, action, ref] = USES.exec(line) ?? []
      if (!action || !ref) continue
      const seen = refs.get(action) ?? { '-': new Set<string>(), '+': new Set<string>() }
      seen[side as '-' | '+'].add(ref)
      refs.set(action, seen)
    }
  }
  const swaps = new Map<string, string>()
  const bare = new Map<string, string | null>()
  for (const [action, seen] of refs) {
    const [old = '', next = ''] = [[...seen['-']][0], [...seen['+']][0]]
    if (seen['-'].size !== 1 || seen['+'].size !== 1 || old === next) continue
    swaps.set(`${action}@${old}`, `${action}@${next}`)
    bare.set(old, bare.has(old) && bare.get(old) !== next ? null : next)
  }
  for (const [old, next] of bare) if (next !== null) swaps.set(old, next)
  return swaps
}

// The line with every swap made in one pass, so no swap rewrites another's output: at each place the longest old
// text that stands as a word of its own wins. A period after a text ends it unless more of a name or version
// follows, as at the end of a sentence.
function swapped(line: string, swaps: ReadonlyMap<string, string>): string {
  const olds = [...swaps.keys()].sort((a, b) => b.length - a.length)
  const escaped = olds.map(old => old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return line.replace(new RegExp(String.raw`(?<![\w.@/-])(?:${escaped})(?![\w-]|\.\w)`, 'g'), old => swaps.get(old)!)
}

// Whether a modified file's patch only swaps pins: every run of removed lines is followed by as many added lines,
// each the removed line at its place with the swaps made, and at least one line changes.
function onlySwapsPins({ status, patch }: ChangedFile, swaps: ReadonlyMap<string, string>): boolean {
  if (status !== 'modified' || patch === null || swaps.size === 0) return false
  let removed: string[] = []
  let added = 0
  for (const line of patch.split('\n')) {
    const mark = line[0]
    if (mark === '-' && added > 0) return false
    if (mark === '-') removed.push(line.slice(1))
    else if (mark === '+' && swapped(removed[added] ?? '', swaps) === line.slice(1)) added++
    else if (mark === '+' || mark === '\\' || added !== removed.length) return false
    else [removed, added] = [[], 0]
  }
  return added === removed.length && /^\+/m.test(patch)
}

// Whether the head's bind record moves forward from the base's: to the version the base's pin names, or, when the base
// has no pin, to a version GitHub holds as a published release.
async function landsRecord($: EngineInterface, repo: string, baseTip: string, headTip: string): Promise<boolean> {
  const before = await versionAt($, repo, RECORD, baseTip)
  const after = before && (await versionAt($, repo, RECORD, headTip))
  if (!before || !after) return false
  const pinned = await pinAt($, repo, baseTip)
  if (pinned === undefined) return false
  if (pinned === null) return isAfter(after, before) && (await releaseDigests($, after)) !== undefined
  return after === pinned && isAfter(pinned, before)
}

// Whether a file is one of the bind's own answers or owned list, which setup and update alone write, changed in place
// by an update's answer (such as keeping no changelog).
const BIND_STATE = new Set(['.bindwright/project.json', '.bindwright/owned'])
const isBindStateEdit = (file: ChangedFile) =>
  file.status === 'modified' && file.paths.every(path => BIND_STATE.has(path))

// Whether a file the PR adds holds exactly the text the head's bind record keeps for its path, as the update wrote it.
async function isRecordText($: EngineInterface, repo: string, headTip: string, file: ChangedFile): Promise<boolean> {
  if (file.status !== 'added' || file.paths.length !== 1) return false
  const kept = await readAt($, repo, RECORD, headTip, `.files[${JSON.stringify(file.paths[0])}] | tojson`)
  const [keptText] = (kept === undefined ? undefined : jsonStrings([kept])) ?? []
  return keptText !== undefined && (await listedText($, repo, headTip, file)) === keptText
}

// The paths the PR changes that keep the research: each one neither the head's record nor the base's names, except a
// Markdown doc edited in place, the bind's answers or owned list edited in place, a file whose only change swaps a pin
// its workflow files swap, and a file added with the text the head's record keeps for it.
async function keptPaths(
  $: EngineInterface,
  repo: string,
  { compare, headTip }: { compare: string; headTip: string },
  listed: readonly ChangedFile[],
  recorded: ReadonlySet<string>,
): Promise<string[]> {
  const isRecorded = (path: string) => path === RECORD || recorded.has(path)
  const isOutside = (file: ChangedFile) =>
    !file.paths.every(isRecorded) && !isDocEdit(file) && !isBindStateEdit(file)
  const mayBeSwap = (file: ChangedFile) => isOutside(file) && file.status === 'modified' && !file.paths.includes(PIN)
  const isWorkflow = isRecordedWorkflow(recorded)
  const isPinSource = (file: ChangedFile) => file.status === 'modified' && file.paths.every(isWorkflow)
  const files = listed.some(mayBeSwap)
    ? await withPatches($, compare, listed, file => mayBeSwap(file) || isPinSource(file))
    : listed
  const swaps = files === undefined ? new Map<string, string>() : pinSwaps(files, recorded)
  const outside = (files ?? listed).filter(file => isOutside(file) && !(mayBeSwap(file) && onlySwapsPins(file, swaps)))
  const kept: ChangedFile[] = []
  for (const file of outside) if (!(await isRecordText($, repo, headTip, file))) kept.push(file)
  return kept.flatMap(file => file.paths.filter(path => !isRecorded(path)))
}

// The rest of an update whose pin the base holds: the paths the PR changes past what its record covers, or undefined.
async function restOfUpdate(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  headTip: string,
  compare: string,
  listed: readonly ChangedFile[],
): Promise<string[] | undefined> {
  if (!(await landsRecord($, repo, baseTip, headTip))) return undefined
  const recorded = await recordedPaths($, repo, baseTip)
  return recorded === undefined ? undefined : keptPaths($, repo, { compare, headTip }, listed, recorded)
}

/**
 * For a PR from `head` into `base` of `repo` that lands a Bindwright update, by one of its exemptions (held-back files,
 * a helper pin moved to a published release, a marketplace pin moved to a later release, or the rest of an update
 * whose pin the base holds), the paths it keeps
 * for research: empty when it opens without research. Undefined for any other PR.
 */
export async function pathsKeepingResearch(
  $: EngineInterface,
  repo: string,
  base: string,
  head: string,
): Promise<string[] | undefined> {
  if (!(await requiresPullRequest($, repo, base))) return undefined
  const baseTip = await tipOf($, repo, base)
  const headTip = await tipOf($, repo, head)
  if (baseTip === undefined || headTip === undefined) return undefined
  const compare = `repos/${repo}/compare/${baseTip}...${headTip}`
  const listed = await changedFiles($, compare)
  if (listed === undefined) return undefined
  if (await landsHeldFiles($, repo, { base, baseTip, head, headTip }, listed)) return []
  if (await landsPublishedPin($, repo, baseTip, headTip, listed)) return []
  if (await landsMarketplacePin($, repo, baseTip, headTip, listed)) return []
  return restOfUpdate($, repo, baseTip, headTip, compare, listed)
}
