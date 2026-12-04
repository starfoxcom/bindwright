import type { EngineInterface } from 'claude-code'

import { jsonStrings, type Listed, listedText, RECORD, readAt } from './bind-reads'

// Whether a PR lands files the base's bind record holds back for a later PR: the update wrote each one's exact text
// there, and the PR changes only those files, each to that text. The record is the base's, which the PR cannot write.

// The paths the record holds back, one JSON string a line.
const HELD_PATHS = '.held // {} | keys[] | tojson'

// A held file is one path, added or modified; a rename or a removal is never held.
const isHeldShape = ({ paths, status }: Listed) => paths.length === 1 && (status === 'modified' || status === 'added')

// The paths the base's record holds back, or undefined when the record cannot be read.
async function heldPaths($: EngineInterface, repo: string, baseTip: string): Promise<Set<string> | undefined> {
  const lines = await readAt($, repo, RECORD, baseTip, HELD_PATHS)
  const paths = lines === undefined ? undefined : jsonStrings(lines === '' ? [] : lines.split('\n'))
  return paths && new Set(paths)
}

// Whether the head's file the PR lists holds exactly the text the base's record holds back for its path.
async function isHeldText(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  headTip: string,
  file: Listed,
): Promise<boolean> {
  const held = await readAt($, repo, RECORD, baseTip, `.held[${JSON.stringify(file.paths[0])}] | tojson`)
  const [heldText] = (held === undefined ? undefined : jsonStrings([held])) ?? []
  return heldText !== undefined && (await listedText($, repo, headTip, file)) === heldText
}

/**
 * Whether every file `listed` names is one the base's bind record holds back, changed to exactly the held text, with
 * no other file changed. `listed` is the PR's changes past the base, and an empty list is no.
 */
export async function landsHeldFiles(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  headTip: string,
  listed: readonly Listed[],
): Promise<boolean> {
  if (listed.length === 0 || !listed.every(isHeldShape)) return false
  const held = await heldPaths($, repo, baseTip)
  if (held === undefined || !listed.every(({ paths }) => held.has(paths[0]!))) return false
  for (const file of listed) {
    if (!(await isHeldText($, repo, baseTip, headTip, file))) return false
  }
  return true
}
