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
