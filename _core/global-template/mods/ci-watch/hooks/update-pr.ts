import type { EngineInterface } from 'claude-code'

import { ghApi, requiresPullRequest, tipOf } from './nothing-new'

// Whether a PR lands the rest of a Bindwright update whose helper pin already landed in a PR of its own: the update
// skill splits an update that moves `.bindwright/helper.json` that way, and the pin's PR carried the research. Every
// answer comes from GitHub, and what a file may be comes from the base alone, which the PR cannot write. The base
// requires a pull request, so its pin went through one; the head holds the base's tip; the head's bind record moves
// forward to the version the base's pin names; and every path the PR changes, both sides of a rename, is the bind
// record or a file the base's record names. Any answer that is not a clean yes is no, so an update that adds a file
// keeps the research.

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

// The paths the head changes against the base, both sides of a rename, when the head holds the base's tip and
// GitHub listed every file. Undefined otherwise.
async function changedPaths(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  headTip: string,
): Promise<string[] | undefined> {
  const summary = String.raw`"\(.status) \(.behind_by) \(.files | length)"`
  const jq = `${summary}, (.files[] | [.filename, .previous_filename // empty] | tojson)`
  const text = await ghApi($, `repos/${repo}/compare/${baseTip}...${headTip}`, jq)
  const [header = '', ...lines] = (text ?? '').split('\n')
  const counts = /^ahead 0 (\d+)$/.exec(header)
  if (!counts || Number(counts[1]) >= MAX_FILES || lines.length !== Number(counts[1])) return undefined
  try {
    const files: unknown[] = lines.map(line => JSON.parse(line))
    const isPaths = files.every(file => Array.isArray(file) && file.every(path => typeof path === 'string'))
    return isPaths ? (files as string[][]).flat() : undefined
  } catch {
    return undefined
  }
}

// Whether version `later` comes after `earlier`; both match VERSION.
function isAfter(later: string, earlier: string): boolean {
  const [a, b] = [later, earlier].map(version => (VERSION.exec(version) ?? []).slice(1).map(Number))
  const index = a!.findIndex((part, at) => part !== b![at])
  return index >= 0 && a![index]! > b![index]!
}

/**
 * Whether a PR from `head` into `base` of `repo` lands the rest of a Bindwright update whose helper pin `base`
 * already holds: the head's bind record moves forward to the pinned version, and every file the PR changes is the
 * record or one the base's record names.
 */
export async function finishesAnUpdate(
  $: EngineInterface,
  repo: string,
  base: string,
  head: string,
): Promise<boolean> {
  if (!(await requiresPullRequest($, repo, base))) return false
  const baseTip = await tipOf($, repo, base)
  const headTip = await tipOf($, repo, head)
  if (baseTip === undefined || headTip === undefined) return false
  const paths = await changedPaths($, repo, baseTip, headTip)
  const pinned = paths && (await versionAt($, repo, PIN, baseTip))
  const before = pinned && (await versionAt($, repo, RECORD, baseTip))
  const after = before && (await versionAt($, repo, RECORD, headTip))
  if (!paths || !pinned || !before || after !== pinned || !isAfter(pinned, before)) return false
  const recorded = await recordedPaths($, repo, baseTip)
  return recorded !== undefined && paths.every(path => path === RECORD || recorded.has(path))
}
