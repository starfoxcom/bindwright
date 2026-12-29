import type { EngineInterface } from 'claude-code'

import {
  jsonLines, keptText, type Listed, listedText, type ReadText, RECORD, VERSION, versionAt,
} from './bind-reads'
import { readCommits } from './branch'
import { ghApi } from './nothing-new'

// How a Bindwright update's exemptions read the head of a PR: from GitHub for a branch it holds, or from the
// clone that holds the commit a push is about to send. Every read that is not clean is undefined.

/** A PR head's files, read in one place, so its exemptions ask the same questions of either copy. */
export type Head = {
  /** The text of a file the PR lists. */
  textOf: ReadText
  /** The version the head's bind record names. */
  recordVersion: () => Promise<string | undefined>
  /** The text the head's bind record keeps for a path, as the release wrote it. */
  recordText: (path: string) => Promise<string | undefined>
  /** The patch of each named file, null where there is none to show. */
  patchesOf: (paths: readonly string[]) => Promise<Map<string, string | null> | undefined>
}

/**
 * A PR's base on GitHub, and the local commit its head becomes, in the shell's folder or in `clone` when the push
 * runs in another one.
 */
export type Commits = { baseTip: string; tip: string; clone?: string }

// The patches GitHub's compare shows for the named files. A JSON string is a jq string literal: both escape the same
// characters, and JSON writes no `\(`.
async function gitHubPatches($: EngineInterface, compare: string, paths: readonly string[]) {
  const wanted = paths.map(path => `.filename == ${JSON.stringify(path)}`).join(' or ')
  const text = await ghApi($, compare, `.files[] | select(${wanted}) | [.filename, (.patch // null)] | tojson`)
  const rows = text === undefined ? undefined : jsonLines(text === '' ? [] : text.split('\n'))
  const isRow = (row: unknown): row is [string, string | null] =>
    Array.isArray(row) && typeof row[0] === 'string' && (row[1] === null || typeof row[1] === 'string')
  return rows?.every(isRow) ? new Map(rows) : undefined
}

/** The head at `headTip` on GitHub, whose `compare` with the base's tip shows its patches. */
export function gitHubHead($: EngineInterface, repo: string, compare: string, headTip: string): Head {
  return {
    textOf: file => listedText($, repo, headTip, file),
    recordVersion: () => versionAt($, repo, RECORD, headTip),
    recordText: path => keptText($, repo, { key: 'files', recordTip: headTip }, path),
    patchesOf: paths => gitHubPatches($, compare, paths),
  }
}

// The text of a git object in the commits' clone, or undefined when it is not there or is not UTF-8, which reads as
// U+FFFD.
async function blobText($: EngineInterface, { clone }: Commits, name: string): Promise<string | undefined> {
  const blob = await readCommits($, clone, ['cat-file', 'blob', name], { isTrimmed: false })
  return blob.exitCode === 0 && !blob.out.includes('\uFFFD') ? blob.out : undefined
}

type BindRecord = { version?: unknown; files?: Record<string, unknown> }

// The bind record at a local commit, or undefined when it is missing or not a JSON object.
async function localRecord($: EngineInterface, commits: Commits): Promise<BindRecord | undefined> {
  const text = await blobText($, commits, `${commits.tip}:${RECORD}`)
  const record = text === undefined ? undefined : jsonLines([text])?.[0]
  return typeof record === 'object' && record !== null ? record : undefined
}

// A file's patch as GitHub shows it: git's hunks without the header before them, null for a change without any and for
// one that also changes the file's mode, which the hunks do not show.
async function localPatch($: EngineInterface, { baseTip, tip, clone }: Commits, path: string) {
  const options = ['-r', '-p', '--no-renames', '--no-ext-diff', '--no-textconv', '--unified=3']
  const args = ['diff-tree', ...options, baseTip, tip, '--', path]
  const diff = await readCommits($, clone, args, { isTrimmed: false })
  if (diff.exitCode !== 0 || diff.out.includes('\uFFFD')) return undefined
  const hunks = diff.out.indexOf('\n@@ ')
  const hasNewMode = /^old mode \d/m.test(diff.out.slice(0, hunks))
  return hunks < 0 || hasNewMode ? null : diff.out.slice(hunks + 1).replace(/\n$/, '')
}

async function localPatches($: EngineInterface, commits: Commits, paths: readonly string[]) {
  const patches = new Map<string, string | null>()
  for (const path of paths) {
    const patch = await localPatch($, commits, path)
    if (patch === undefined) return undefined
    patches.set(path, patch)
  }
  return patches
}

/** The head as the local commit `tip`, before a push sends it, for a base whose tip that commit contains. */
export function cloneHead($: EngineInterface, commits: Commits): Head {
  let reading: Promise<BindRecord | undefined> | undefined
  const record = () => (reading ??= localRecord($, commits))
  return {
    textOf: ({ sha }) => (sha === null ? Promise.resolve(undefined) : blobText($, commits, sha)),
    recordVersion: async () => {
      const version = (await record())?.version
      return typeof version === 'string' && VERSION.test(version) ? version : undefined
    },
    recordText: async path => {
      const text = (await record())?.files?.[path]
      return typeof text === 'string' ? text : undefined
    },
    patchesOf: paths => localPatches($, commits, paths),
  }
}

// A file git's raw diff lists as added, modified, deleted or of another type: its mode and blob after the change, the
// letter, its path.
const RAW_LINE = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]{40,64}) ([AMDT])\t(.+)$/
const STATUSES = { A: 'added', M: 'modified', D: 'removed' } as const
const isRegular = (mode: string) => mode === '100644' || mode === '100755'

/**
 * The files the local commit changes past the base's tip, or past where it left the base when `isFromFork`. Undefined
 * when git cannot say, or one of them changes type or ends as anything but a regular file (a symlink, a submodule),
 * unless `keepsIrregular` lists that one as `irregular` with no blob to read.
 */
export async function filesPast(
  $: EngineInterface, { baseTip, tip, clone }: Commits, { isFromFork = false, keepsIrregular = false } = {},
): Promise<Listed[] | undefined> {
  const from = isFromFork ? ['--merge-base'] : []
  const options = ['-r', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none', ...from]
  const diff = await readCommits($, clone, ['diff-tree', ...options, baseTip, tip, '--'])
  if (diff.exitCode !== 0) return undefined
  const listed: Listed[] = []
  for (const line of diff.out.split(/\r?\n/).filter(text => text !== '')) {
    const [, mode = '', sha = '', letter = '', path = ''] = RAW_LINE.exec(line) ?? []
    const isIrregular = letter === 'T' || (letter !== 'D' && !isRegular(mode))
    if (path === '' || (isIrregular && !keepsIrregular)) return undefined
    const status = isIrregular ? 'irregular' : STATUSES[letter as keyof typeof STATUSES]
    listed.push({ paths: [path], status, sha: isIrregular || letter === 'D' ? null : sha })
  }
  return listed
}
