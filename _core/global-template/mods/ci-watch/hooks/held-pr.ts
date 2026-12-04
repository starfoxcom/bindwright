import type { EngineInterface } from 'claude-code'

import { jsonLines, jsonStrings, type Listed, RECORD, readAt } from './bind-reads'
import { ghApi } from './nothing-new'

// Whether a PR lands files the base's bind record holds back for a later PR: the update wrote each one's exact text
// there, and the PR changes only those files, each to that text. The record is the base's, which the PR cannot write.

// The paths the record holds back, one JSON string a line.
const HELD_PATHS = '.held // {} | keys[] | tojson'
// A file at the head as one JSON row: the id of the blob GitHub served and its decoded text. The contents API answers
// a symlink to a file in the repo with the target's blob, so the id tells it from the file the PR lists at the path.
// The raw media type is never asked for.
const HEAD_TEXT = 'select(.type == "file" and .encoding == "base64") | [.sha, (.content | @base64d)] | tojson'

// Each segment is escaped, so a name with a space or `#` stays one segment of the contents API's path.
const contentsPath = (path: string) => path.split('/').map(encodeURIComponent).join('/')

// A held file is one path, added or modified; a rename or a removal is never held.
const isHeldShape = ({ paths, status }: Listed) => paths.length === 1 && (status === 'modified' || status === 'added')

// The paths the base's record holds back, or undefined when the record cannot be read.
async function heldPaths($: EngineInterface, repo: string, baseTip: string): Promise<Set<string> | undefined> {
  const lines = await readAt($, repo, RECORD, baseTip, HELD_PATHS)
  const paths = lines === undefined ? undefined : jsonStrings(lines === '' ? [] : lines.split('\n'))
  return paths && new Set(paths)
}

// The served blob id and text a head read printed, or undefined when it is not that row.
function headRow(output: string | undefined): [string, string] | undefined {
  const row = output === undefined ? undefined : jsonLines([output])?.[0]
  const isRow = Array.isArray(row) && row.length === 2 && row.every(item => typeof item === 'string')
  return isRow ? (row as [string, string]) : undefined
}

// Whether the head's file at the listed path is the blob the PR lists there and holds exactly the text the base's
// record holds back for it.
async function isHeldText(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  headTip: string,
  { paths, sha }: Listed,
): Promise<boolean> {
  const path = paths[0]!
  const held = await readAt($, repo, RECORD, baseTip, `.held[${JSON.stringify(path)}] | tojson`)
  const head = await ghApi($, `repos/${repo}/contents/${contentsPath(path)}?ref=${headTip}`, HEAD_TEXT)
  const [heldText] = (held === undefined ? undefined : jsonStrings([held])) ?? []
  const [served, text] = headRow(head) ?? []
  return sha !== null && heldText !== undefined && served === sha && text === heldText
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
