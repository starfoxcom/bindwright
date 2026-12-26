import type { EngineInterface } from 'claude-code'

import { ghApi } from './nothing-new'

// The reads of a Bindwright update's files that its exemptions share. Each file is read at a commit, so an answer is
// what GitHub holds there; any answer that is not clean is undefined.

export const PIN = '.bindwright/helper.json'
export const RECORD = '.bindwright/pristine.json'
// A large file comes whole only as raw content.
export const RAW = 'application/vnd.github.raw'
export const VERSION = /^(\d+)\.(\d+)\.(\d+)$/

/**
 * A changed file as the paths it names (a rename's new and old path), GitHub's status for it, and the id of its blob
 * at the head, null where GitHub lists none.
 */
export type Listed = { paths: string[]; status: string; sha: string | null }

// Whether a file is a Markdown doc the PR edits in place, as the update skill asks a session to do for docs that
// describe what the release changed. Its path keeps to the portable file name set.
export const isDocEdit = (file: Listed) =>
  file.status === 'modified' && file.paths.every(path => /^[A-Za-z0-9._/-]+\.md$/i.test(path))

// A file's output at a commit, read through `jq` from its raw content, or undefined on any failure.
export function readAt($: EngineInterface, repo: string, path: string, sha: string, jq: string) {
  return ghApi($, `repos/${repo}/contents/${path}?ref=${sha}`, jq, false, RAW)
}

// Each line read as JSON, or undefined when a line is not JSON.
export function jsonLines(lines: readonly string[]): unknown[] | undefined {
  try {
    return lines.map(line => JSON.parse(line))
  } catch {
    return undefined
  }
}

// Each line read as one JSON string, or undefined when a line is not one.
export function jsonStrings(lines: readonly string[]): string[] | undefined {
  const parsed = jsonLines(lines)
  return parsed?.every(item => typeof item === 'string') ? (parsed as string[]) : undefined
}

// The version a file at a commit names in `.version`, or undefined.
export async function versionAt(
  $: EngineInterface,
  repo: string,
  path: string,
  sha: string,
): Promise<string | undefined> {
  const version = await readAt($, repo, path, sha, '.version')
  return version !== undefined && VERSION.test(version) ? version : undefined
}

// A file at the head as one JSON row: the id of the blob GitHub served and its decoded text. The contents API answers
// a symlink to a file in the repo with the target's blob, so the id tells it from the file the PR lists at the path.
// The raw media type is never asked for.
const SERVED = 'select(.type == "file" and .encoding == "base64") | [.sha, (.content | @base64d)] | tojson'

// Each segment is escaped, so a name with a space or `#` stays one segment of the contents API's path.
const contentsPath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

// The served blob id and text a head read printed, or undefined when it is not that row.
function servedRow(output: string | undefined): [string, string] | undefined {
  const row = output === undefined ? undefined : jsonLines([output])?.[0]
  const isRow = Array.isArray(row) && row.length === 2 && row.every(item => typeof item === 'string')
  return isRow ? (row as [string, string]) : undefined
}

// The blob id and text GitHub serves for a path at a commit or tag, or undefined when it serves no regular file.
async function servedAt($: EngineInterface, repo: string, path: string, ref: string) {
  return servedRow(await ghApi($, `repos/${repo}/contents/${contentsPath(path)}?ref=${ref}`, SERVED))
}

/** The text of a file at a commit or tag of `repo`, or undefined when it cannot be read cleanly. */
export async function textAt($: EngineInterface, repo: string, path: string, ref: string) {
  return (await servedAt($, repo, path, ref))?.[1]
}

/**
 * The text of a file the PR lists, read at the head: undefined unless GitHub served exactly the blob listed at its
 * path, as a regular file. Every read of the head's files goes through here, so the bytes checked are the PR's own.
 */
export async function listedText(
  $: EngineInterface,
  repo: string,
  headTip: string,
  { paths, sha }: Listed,
): Promise<string | undefined> {
  if (sha === null) return undefined
  const [served, text] = (await servedAt($, repo, paths[0]!, headTip)) ?? []
  return served === sha ? text : undefined
}

/** Reads the text of a file a PR lists, or undefined when it cannot be read cleanly. */
export type ReadText = (file: Listed) => Promise<string | undefined>

/**
 * The text the bind record at `recordTip` on GitHub keeps under `key` for `path`: `files` for what the bind wrote,
 * `held` for what it holds back for a later PR. Undefined when it keeps none or the read is unclear.
 */
export async function keptText(
  $: EngineInterface,
  repo: string,
  { key, recordTip }: { key: 'files' | 'held'; recordTip: string },
  path: string,
): Promise<string | undefined> {
  const kept = await readAt($, repo, RECORD, recordTip, `.${key}[${JSON.stringify(path)}] | tojson`)
  return (kept === undefined ? undefined : jsonStrings([kept]))?.[0]
}

// How many entries named helper.json the `.bindwright` folder listing holds: 0 or 1.
const PIN_COUNT = '[.[] | select(.name == "helper.json")] | length'

/**
 * The helper pin's version at a commit, null when the commit's `.bindwright` folder has no pin, or undefined when
 * GitHub cannot say, so a failed read never passes for a missing pin.
 */
export async function pinAt($: EngineInterface, repo: string, sha: string): Promise<string | null | undefined> {
  const count = await ghApi($, `repos/${repo}/contents/.bindwright?ref=${sha}`, PIN_COUNT)
  if (count === '0') return null
  return count === '1' ? versionAt($, repo, PIN, sha) : undefined
}

// Whether version `later` comes after `earlier`; both match VERSION.
export function isAfter(later: string, earlier: string): boolean {
  const [a, b] = [later, earlier].map(version => (VERSION.exec(version) ?? []).slice(1).map(Number))
  const index = a!.findIndex((part, at) => part !== b![at])
  return index >= 0 && a![index]! > b![index]!
}
