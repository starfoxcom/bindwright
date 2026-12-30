import type { EngineInterface } from 'claude-code'

import {
  isAfter, isDocEdit, jsonLines, jsonStrings, type Listed, PIN, pinAt, RECORD, readAt, versionAt,
} from './bind-reads'
import { readCommits } from './branch'
import { fillsOpenCells } from './filled-cells'
import { cloneHead, type Commits, filesPast, gitHubHead, type Head } from './head-reads'
import { landsHeldFiles, type PrBranches } from './held-pr'
import { landsMarketplacePin } from './marketplace-pin'
import { ghApi, requiresPullRequest, tipOf } from './nothing-new'
import { onlyRewritesLines } from './patch-lines'
import { landsPublishedPin, releaseDigests } from './pin-pr'
import { landsReleaseWorkflow } from './release-workflow'

// Whether a PR takes the research off the files of a Bindwright update, by one of five exemptions, each a clean yes
// or no. Files a bind record holds back, the base's or another branch's that requires a pull request, each changed to
// its held text, beside any Markdown docs edited in place (held-pr.ts). A helper pin moved to a published release,
// the only file changed (pin-pr.ts). A marketplace's pin of one plugin moved to a later release, the only change
// (marketplace-pin.ts). The routine review's workflow at the newest release's own text (release-workflow.ts). The
// rest of an update whose pin the base already holds: the head's bind record moves forward to the version the base's
// pin names, or to a published release when the base has no pin, and every path the PR changes is the bind record or
// a file the base's record names, a Markdown doc or the bind's answers or owned list (.bindwright/project.json,
// .bindwright/owned) edited in place, or a project file whose only change swaps a workflow pin that a recorded
// workflow file of the same PR swaps, as when a doc names it, or a file it adds, or moves from a path the base's
// record names, with exactly the text the head's record keeps for it, as the release wrote it. The base requires a
// pull request, so its files went through one; the head holds the base's tip. Any answer that is not a clean yes is
// no, so an update that adds a file of its own, or changes an added file after the update wrote it, keeps the
// research. A push to an open PR is judged the same way, its files read from the clone the push runs in, since
// GitHub does not hold them yet, and one to the rest of an update must also move it to a later release, with each of
// its files as that release wrote it (movesRelease), or only fill open cells of the credential inventory
// (filled-cells.ts).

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

/** The files a PR changes since its head left its base, and whether the head lacks the base's tip. */
type Changes = { files: ChangedFile[]; isBehind: boolean }

/** The PR's changes as GitHub's `compare` lists them, without their patches. Undefined unless it listed every file. */
export async function changedFiles($: EngineInterface, compare: string): Promise<Changes | undefined> {
  const summary = String.raw`"\(.status) \(.behind_by) \(.files | length)"`
  const jq = `${summary}, (.files[] | {paths: [.filename, .previous_filename // empty], status, sha} | tojson)`
  const text = await ghApi($, compare, jq)
  const [header = '', ...lines] = (text ?? '').split('\n')
  const [, state, count = ''] = /^(ahead 0|diverged \d+) (\d+)$/.exec(header) ?? []
  if (state === undefined || Number(count) >= MAX_FILES || lines.length !== Number(count)) return undefined
  const files = jsonLines(lines)
  if (!files?.every(isListedFile)) return undefined
  return { files: files.map(file => ({ ...file, patch: null })), isBehind: state !== 'ahead 0' }
}

/**
 * The files with the head's patch filled in for each one `isWanted` names, asked for by name so a large update's
 * answer holds only those. Undefined when the answer misses a wanted file or cannot be read.
 */
async function withPatches(
  head: Head,
  files: readonly ChangedFile[],
  isWanted: (file: ChangedFile) => boolean,
): Promise<ChangedFile[] | undefined> {
  const names = files.filter(isWanted).map(file => file.paths[0]!)
  if (names.length === 0) return [...files]
  const patches = await head.patchesOf(names)
  if (patches === undefined || names.some(name => !patches.has(name))) return undefined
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

// Whether a modified file's patch only swaps pins: each changed line is the old one with the swaps made.
const onlySwapsPins = ({ status, patch }: ChangedFile, swaps: ReadonlyMap<string, string>): boolean =>
  status === 'modified' && patch !== null && swaps.size > 0
  && onlyRewritesLines(patch, (old, next) => swapped(old, swaps) === next)

// Whether the head's bind record moves forward from the base's: to the version the base's pin names, or, when the base
// has no pin, to a version GitHub holds as a published release.
async function landsRecord($: EngineInterface, repo: string, baseTip: string, head: Head): Promise<boolean> {
  const before = await versionAt($, repo, RECORD, baseTip)
  const after = before && (await head.recordVersion())
  if (!before || !after) return false
  const pinned = await pinAt($, repo, baseTip)
  if (pinned === undefined) return false
  if (pinned === null) return isAfter(after, before) && (await releaseDigests($, after)) !== undefined
  return after === pinned && isAfter(pinned, before)
}

// Whether a file is one of the bind's own answers or owned list, which setup and update alone write, changed in place
// by an update's answer (such as keeping no changelog).
const BIND_STATE = new Set(['.bindwright/project.json', '.bindwright/owned'])
const isBindStateEdit = (file: Listed) =>
  file.status === 'modified' && file.paths.every(path => BIND_STATE.has(path))

// Whether a file the PR adds, or renames from a path the base's record names, holds exactly the text the head's bind
// record keeps for its path, as the update wrote it.
async function isRecordText(head: Head, file: ChangedFile, recorded: ReadonlySet<string>): Promise<boolean> {
  const isAdded = file.status === 'added' && file.paths.length === 1
  const isMoved = file.status === 'renamed' && file.paths.length === 2 && recorded.has(file.paths[1]!)
  if (!isAdded && !isMoved) return false
  const text = await head.recordText(file.paths[0]!)
  return text !== undefined && (await head.textOf(file)) === text
}

// The paths the PR changes that keep the research: each one neither the head's record nor the base's names, except a
// Markdown doc edited in place, the bind's answers or owned list edited in place, a file whose only change swaps a pin
// its workflow files swap, and a file added, or moved from a recorded path, with the text the head's
// record keeps for it.
async function keptPaths(
  head: Head, listed: readonly ChangedFile[], recorded: ReadonlySet<string>,
): Promise<string[]> {
  const isRecorded = (path: string) => path === RECORD || recorded.has(path)
  const isOutside = (file: ChangedFile) =>
    !file.paths.every(isRecorded) && !isDocEdit(file) && !isBindStateEdit(file)
  const mayBeSwap = (file: ChangedFile) => isOutside(file) && file.status === 'modified' && !file.paths.includes(PIN)
  const isWorkflow = isRecordedWorkflow(recorded)
  const isPinSource = (file: ChangedFile) => file.status === 'modified' && file.paths.every(isWorkflow)
  const files = listed.some(mayBeSwap)
    ? await withPatches(head, listed, file => mayBeSwap(file) || isPinSource(file))
    : listed
  const swaps = files === undefined ? new Map<string, string>() : pinSwaps(files, recorded)
  const outside = (files ?? listed).filter(file => isOutside(file) && !(mayBeSwap(file) && onlySwapsPins(file, swaps)))
  const kept: ChangedFile[] = []
  for (const file of outside) if (!(await isRecordText(head, file, recorded))) kept.push(file)
  return kept.flatMap(file => file.paths.filter(path => !isRecorded(path)))
}

// The rest of an update whose pin the base holds: the paths the PR changes past what its record covers, or undefined.
async function restOfUpdate(
  $: EngineInterface, repo: string, baseTip: string, head: Head, listed: readonly ChangedFile[],
): Promise<string[] | undefined> {
  if (!(await landsRecord($, repo, baseTip, head))) return undefined
  const recorded = await recordedPaths($, repo, baseTip)
  return recorded === undefined ? undefined : keptPaths(head, listed, recorded)
}

// Whether a PR's changes are, text for text, what one of the exact exemptions allows: held-back files, a helper pin
// moved to a published release, the review workflow at the newest release's text, or a marketplace pin moved to a later
// release.
async function landsExactly(
  $: EngineInterface, repo: string, branches: PrBranches, head: Head, listed: readonly ChangedFile[],
): Promise<boolean> {
  if (await landsHeldFiles($, repo, branches, head.textOf, listed)) return true
  if (await landsPublishedPin($, repo, branches.baseTip, head.textOf, listed)) return true
  if (await landsReleaseWorkflow($, repo, branches, head.textOf, listed)) return true
  return landsMarketplacePin($, repo, branches.baseTip, head.textOf, listed)
}

/** The paths of a PR that keep its research, and whether its branch lacks the base's tip, which keeps it too. */
export type Kept = { paths: string[]; isBehind: boolean }

/**
 * For a PR from `head` into `base` of `repo` that lands a Bindwright update by one of its exemptions, the paths it
 * keeps for research: it opens without any when there are none and its branch holds the base's tip. Undefined for any
 * other PR.
 */
export async function pathsKeepingResearch(
  $: EngineInterface,
  repo: string,
  base: string,
  head: string,
): Promise<Kept | undefined> {
  if (!(await requiresPullRequest($, repo, base))) return undefined
  const baseTip = await tipOf($, repo, base)
  const headTip = await tipOf($, repo, head)
  if (baseTip === undefined || headTip === undefined) return undefined
  const compare = `repos/${repo}/compare/${baseTip}...${headTip}`
  const changes = await changedFiles($, compare)
  if (changes === undefined) return undefined
  const reads = gitHubHead($, repo, compare, headTip)
  const isExact = await landsExactly($, repo, { base, baseTip, head }, reads, changes.files)
  const paths = isExact ? [] : await restOfUpdate($, repo, baseTip, reads, changes.files)
  return paths && { paths, isBehind: changes.isBehind }
}

// Whether a push moves an open update from the release its PR shows at `prHead` to a later one, and every file the push
// itself changes is as that release wrote it: a file its record names holds the record's text, and any other is one the
// release dropped, or a Markdown doc or the bind's answers or owned list edited in place. A file merged by hand keeps
// the research, and so does one put back to the base's copy, which the PR's own diff no longer lists. Only a file the
// PR changes neither before the push nor after it is left out: a merge of the base brought it in, a symlink or a
// submodule included. One of the PR's own that ends as either has no text to match, so it keeps the research.
async function movesRelease(
  $: EngineInterface, repo: string, commits: Commits & { prHead: string }, head: Head, files: readonly Listed[],
): Promise<boolean> {
  const before = await versionAt($, repo, RECORD, commits.prHead)
  const after = before && (await head.recordVersion())
  if (!before || !after || !isAfter(after, before)) return false
  const { baseTip, tip, prHead, clone } = commits
  const pushed = await filesPast($, { baseTip: prHead, tip, clone }, { keepsIrregular: true })
  const shown = await filesPast($, { baseTip, tip: prHead, clone }, { isFromFork: true, keepsIrregular: true })
  if (pushed === undefined || shown === undefined) return false
  const ownPaths = new Set([...shown, ...files].map(file => file.paths[0]!))
  for (const file of pushed) {
    const path = file.paths[0]!
    if (path === RECORD || !ownPaths.has(path)) continue
    const text = await head.recordText(path)
    const isAsWritten = text === undefined
      ? file.status === 'removed' || isDocEdit(file) || isBindStateEdit(file)
      : (await head.textOf(file)) === text
    if (!isAsWritten) return false
  }
  return true
}

/**
 * Whether a push of the local commit `tip` to an open PR, whose head on GitHub is `prHead`, only lands what a
 * Bindwright update or a marketplace pin move wrote: it leaves the PR one of the exact exemptions, moves the rest of
 * an update to a later release, or only fills open cells of its credential inventory. The commit must hold the base's tip, and its files
 * are read from the shell's folder, or from `clone` when the push runs in another one.
 */
export async function pushLandsUpdate(
  $: EngineInterface, repo: string, branches: PrBranches,
  { prHead, tip, clone }: { prHead: string; tip: string; clone?: string },
): Promise<boolean> {
  const commits = { baseTip: branches.baseTip, tip, prHead, clone }
  const contains = await readCommits($, clone, ['merge-base', '--is-ancestor', commits.baseTip, tip])
  const listed: Listed[] | undefined = contains.exitCode === 0 ? await filesPast($, commits) : undefined
  if (listed === undefined || !(await requiresPullRequest($, repo, branches.base))) return false
  const files = listed.map(file => ({ ...file, patch: null }))
  const head = cloneHead($, commits)
  if (await landsExactly($, repo, branches, head, files)) return true
  const kept = await restOfUpdate($, repo, branches.baseTip, head, files)
  if (kept?.length !== 0) return false
  return (await movesRelease($, repo, commits, head, files)) || fillsOpenCells($, commits)
}
