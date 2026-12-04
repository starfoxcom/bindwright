import type { EngineInterface } from 'claude-code'

import { ghApi, requiresPullRequest, tipOf } from './nothing-new'

// Whether a PR lands the rest of a Bindwright update whose helper pin already landed in a PR of its own: the update
// skill splits an update that moves `.bindwright/helper.json` that way, and the pin's PR carried the research. Every
// answer comes from GitHub, and what a file may be comes from the base alone, which the PR cannot write. The base
// requires a pull request, so its pin went through one; the head holds the base's tip; the head's bind record moves
// forward to the version the base's pin names; and every path the PR changes, both sides of a rename, is the bind
// record or a file the base's record names, or a project file whose only change swaps a workflow pin that a recorded
// workflow file of the same PR swaps, as when a doc names it. Any answer that is not a clean yes is no, so an update
// that adds a file keeps the research.

const PIN = '.bindwright/helper.json'
const RECORD = '.bindwright/pristine.json'
// A large bind record comes whole only as raw content.
const RAW = 'application/vnd.github.raw'
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/
// GitHub's compare lists at most this many files, so a list this long may be cut.
const MAX_FILES = 300

// A file's JSON at a commit, read through `jq`, or undefined on any failure.
function readAt($: EngineInterface, repo: string, path: string, sha: string, jq: string) {
  return ghApi($, `repos/${repo}/contents/${path}?ref=${sha}`, jq, false, RAW)
}

// Each line read as one JSON string, or undefined when a line is not one.
function jsonStrings(lines: readonly string[]): string[] | undefined {
  try {
    const parsed: unknown[] = lines.map(line => JSON.parse(line))
    return parsed.every(item => typeof item === 'string') ? (parsed as string[]) : undefined
  } catch {
    return undefined
  }
}

// The version a file at a commit names in `.version`, or undefined.
async function versionAt($: EngineInterface, repo: string, path: string, sha: string): Promise<string | undefined> {
  const version = await readAt($, repo, path, sha, '.version')
  return version !== undefined && VERSION.test(version) ? version : undefined
}

// The paths the base's bind record names, or undefined.
async function recordedPaths($: EngineInterface, repo: string, sha: string): Promise<Set<string> | undefined> {
  const text = await readAt($, repo, RECORD, sha, '.files | keys[] | tojson')
  const paths = text === undefined ? undefined : jsonStrings(text === '' ? [] : text.split('\n'))
  return paths && new Set(paths)
}

/**
 * A file the PR changes: its path and a rename's old path, GitHub's status, and its patch, null where GitHub has
 * none or it was not asked for.
 */
export type ChangedFile = { paths: string[]; status: string; patch: string | null }

const isListedFile = (file: unknown): file is Omit<ChangedFile, 'patch'> => {
  const { paths, status } = (file ?? {}) as Partial<ChangedFile>
  const isPaths = Array.isArray(paths) && paths.length > 0 && paths.every(path => typeof path === 'string')
  return isPaths && typeof status === 'string'
}

// Each line read as JSON, or undefined when a line is not JSON.
function jsonLines(lines: readonly string[]): unknown[] | undefined {
  try {
    return lines.map(line => JSON.parse(line))
  } catch {
    return undefined
  }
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
  const jq = `${summary}, (.files[] | {paths: [.filename, .previous_filename // empty], status} | tojson)`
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

// Whether version `later` comes after `earlier`; both match VERSION.
function isAfter(later: string, earlier: string): boolean {
  const [a, b] = [later, earlier].map(version => (VERSION.exec(version) ?? []).slice(1).map(Number))
  const index = a!.findIndex((part, at) => part !== b![at])
  return index >= 0 && a![index]! > b![index]!
}

/**
 * For a PR from `head` into `base` of `repo` that lands the rest of a Bindwright update whose helper pin `base`
 * already holds (the head's bind record moves forward to the pinned version), the paths it changes that are neither
 * the record, nor one the base's record names, nor in a file whose only change swaps a pin its workflow files swap:
 * empty when it opens without research. Undefined for any other PR.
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
  const pinned = listed && (await versionAt($, repo, PIN, baseTip))
  const before = pinned && (await versionAt($, repo, RECORD, baseTip))
  const after = before && (await versionAt($, repo, RECORD, headTip))
  if (!listed || !pinned || !before || after !== pinned || !isAfter(pinned, before)) return undefined
  const recorded = await recordedPaths($, repo, baseTip)
  if (recorded === undefined) return undefined
  const isRecorded = (path: string) => path === RECORD || recorded.has(path)
  const isOutside = (file: ChangedFile) => !file.paths.every(isRecorded)
  const mayBeSwap = (file: ChangedFile) => isOutside(file) && file.status === 'modified' && !file.paths.includes(PIN)
  const isWorkflow = isRecordedWorkflow(recorded)
  const isPinSource = (file: ChangedFile) => file.status === 'modified' && file.paths.every(isWorkflow)
  const files = listed.some(mayBeSwap)
    ? await withPatches($, compare, listed, file => mayBeSwap(file) || isPinSource(file))
    : listed
  const swaps = files === undefined ? new Map<string, string>() : pinSwaps(files, recorded)
  const kept = (files ?? listed).filter(file => isOutside(file) && !(mayBeSwap(file) && onlySwapsPins(file, swaps)))
  return kept.flatMap(file => file.paths.filter(path => !isRecorded(path)))
}
