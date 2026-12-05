import type { EngineInterface } from 'claude-code'

import { isAfter, jsonLines, type Listed, listedText, PIN, pinAt, VERSION } from './bind-reads'
import { ghApi } from './nothing-new'

// Whether a PR moves the helper pin to a published release of Bindwright and changes nothing else. The pin names each
// file of the release by URL and SHA-256, and both must match the release's own asset, whose digest GitHub computed
// when the asset was uploaded.

const UPSTREAM = 'starfoxcom/bindwright'
const HEX64 = /^[0-9a-f]{64}$/
// The keys of one pin entry, sorted, as `Object.keys` lists them.
const ENTRY_KEYS = 'file,sha256,url'
// The release's header line, then each asset's name and digest as a JSON row.
const RELEASE_JQ = String.raw`"\(.draft) \(.prerelease) \(.tag_name)", (.assets[] | [.name, .digest] | tojson)`

type PinEntry = { file: string; url: string; sha256: string }
type Pin = { version: string; entries: PinEntry[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// An entry names its file, URL and SHA-256, and nothing else.
function isEntry(value: unknown): value is PinEntry {
  if (!isRecord(value)) return false
  return Object.keys(value).sort().join() === ENTRY_KEYS && Object.values(value).every(item => typeof item === 'string')
}

// The pin a helper.json holds: its version, and every other key an entry, at least one.
function pinOf(doc: unknown): Pin | undefined {
  if (!isRecord(doc) || typeof doc.version !== 'string' || !VERSION.test(doc.version)) return undefined
  const entries = Object.entries(doc).filter(([key]) => key !== 'version').map(([, value]) => value)
  return entries.length > 0 && entries.every(isEntry) ? { version: doc.version, entries } : undefined
}

// A release asset row: its name, and its digest or null when GitHub has none.
const isAssetRow = (row: unknown): row is [string, string | null] =>
  Array.isArray(row) &&
  row.length === 2 &&
  typeof row[0] === 'string' &&
  (row[1] === null || typeof row[1] === 'string')

/**
 * The digest GitHub holds for each asset of the published release `v<version>` of Bindwright, by file name. Undefined
 * when that release is missing, a draft or a prerelease. An asset without a digest is left out, so it never matches.
 */
export async function releaseDigests(
  $: EngineInterface,
  version: string,
): Promise<Map<string, string> | undefined> {
  const text = await ghApi($, `repos/${UPSTREAM}/releases/tags/v${version}`, RELEASE_JQ)
  const [header = '', ...rows] = (text ?? '').split('\n')
  if (header !== `false false v${version}`) return undefined
  const assets = jsonLines(rows)
  if (!assets?.every(isAssetRow)) return undefined
  const digests = new Map<string, string>()
  for (const [name, digest] of assets) {
    if (digests.has(name)) return undefined
    if (digest !== null) digests.set(name, digest)
  }
  return digests
}

// The head's helper.json the PR lists, as parsed JSON, or undefined.
async function headPinDoc($: EngineInterface, repo: string, headTip: string, file: Listed): Promise<unknown> {
  const text = await listedText($, repo, headTip, file)
  return text === undefined ? undefined : jsonLines([text])?.[0]
}

// Whether an entry names the release's asset of its file, at the release's download URL, with that asset's digest.
function entryMatches(entry: PinEntry, version: string, digests: ReadonlyMap<string, string>): boolean {
  const url = `https://github.com/${UPSTREAM}/releases/download/v${version}/${entry.file}`
  return entry.url === url && HEX64.test(entry.sha256) && digests.get(entry.file) === `sha256:${entry.sha256}`
}

// Whether the change is the helper pin alone, added or modified.
const isPinChange = ({ paths, status }: Listed) =>
  paths.length === 1 && paths[0] === PIN && (status === 'modified' || status === 'added')

/**
 * Whether `listed` is the helper pin alone and the head's pin names a published release of Bindwright, each entry
 * matching that release's asset. A base that holds a pin takes the head's only if it is a later version.
 */
export async function landsPublishedPin(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  headTip: string,
  listed: readonly Listed[],
): Promise<boolean> {
  if (listed.length !== 1 || !isPinChange(listed[0]!)) return false
  const pin = pinOf(await headPinDoc($, repo, headTip, listed[0]!))
  if (pin === undefined) return false
  const basePin = await pinAt($, repo, baseTip)
  if (basePin === undefined || (basePin !== null && !isAfter(pin.version, basePin))) return false
  const digests = await releaseDigests($, pin.version)
  return digests !== undefined && pin.entries.every(entry => entryMatches(entry, pin.version, digests))
}
