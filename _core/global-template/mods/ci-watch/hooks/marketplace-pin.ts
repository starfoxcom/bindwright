import type { EngineInterface } from 'claude-code'

import { isAfter, jsonLines, type Listed, type ReadText, readAt, VERSION } from './bind-reads'

// Whether a PR moves one plugin of a marketplace to a later release and changes nothing else. A plugin installed from
// its GitHub release archive names that archive's download URL and SHA-256; the PR moves the plugin's version and both
// fields to the later release of the same repo, at the file name `<plugin>-<version>.zip` the release ships. Every
// other key of the file, and of the entry, stays as it was. The release may not be published yet, since a marketplace
// pins it before it goes out, so the digest is checked for its form only.

const MARKETPLACE = '.claude-plugin/marketplace.json'
const HEX64 = /^[0-9a-f]{64}$/
// A release archive's download URL, capturing its repo's owner and name.
const ARCHIVE = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/releases\/download\/v[0-9.]+\/[^/]+$/

type Archive = { name: string; version: string; url: string; sha256: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// A plugin entry's name, version and archive fields, or undefined when it is not installed from a release archive.
function archiveOf(entry: unknown): Archive | undefined {
  if (!isRecord(entry) || !isRecord(entry.source) || entry.source.source !== 'archive') return undefined
  const { name, version } = entry
  const { url, sha256 } = entry.source
  const fields = [name, version, url, sha256]
  if (!fields.every(field => typeof field === 'string') || !VERSION.test(version as string)) return undefined
  return { name, version, url, sha256 } as Archive
}

// A value as JSON with every object's keys sorted, since `jq` prints the base's copy with its keys sorted.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (!isRecord(value)) return JSON.stringify(value)
  const keys = Object.keys(value).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}

// The entry with its version and archive fields left out, so two entries compare on everything else.
const restOf = (entry: Record<string, unknown>) =>
  canonical({ ...entry, version: null, source: { ...(entry.source as object), url: null, sha256: null } })

// Whether the head's archive is the base's plugin at a later release of the same repo.
function movesForward(before: Archive, after: Archive): boolean {
  const [, owner, name] = ARCHIVE.exec(before.url) ?? []
  if (owner === undefined || after.name !== before.name || !isAfter(after.version, before.version)) return false
  const tag = `v${after.version}`
  const url = `https://github.com/${owner}/${name}/releases/download/${tag}/${after.name}-${after.version}.zip`
  return after.url === url && HEX64.test(after.sha256)
}

// Whether the head document differs from the base only in one plugin entry moved forward.
function movesOnePlugin(base: unknown, head: unknown): boolean {
  if (!isRecord(base) || !isRecord(head) || !Array.isArray(base.plugins) || !Array.isArray(head.plugins)) return false
  const [before, after] = [base.plugins, head.plugins] as unknown[][]
  if (before!.length !== after!.length) return false
  if (canonical({ ...base, plugins: null }) !== canonical({ ...head, plugins: null })) return false
  const moved = before!.flatMap((entry, at) => (canonical(entry) === canonical(after![at]) ? [] : [at]))
  if (moved.length !== 1) return false
  const [old, next] = [before![moved[0]!], after![moved[0]!]]
  const [oldArchive, nextArchive] = [archiveOf(old), archiveOf(next)]
  if (oldArchive === undefined || nextArchive === undefined) return false
  return restOf(old as Record<string, unknown>) === restOf(next as Record<string, unknown>) &&
    movesForward(oldArchive, nextArchive)
}

/**
 * Whether `listed` is the marketplace file alone, modified, and the head's copy, which `textOf` reads, moves one
 * plugin to a later release of its own repo, changing nothing else in the file.
 */
export async function landsMarketplacePin(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  textOf: ReadText,
  listed: readonly Listed[],
): Promise<boolean> {
  const [file] = listed
  if (listed.length !== 1 || file!.status !== 'modified' || file!.paths.join() !== MARKETPLACE) return false
  const baseText = await readAt($, repo, MARKETPLACE, baseTip, 'tojson')
  const headText = await textOf(file!)
  if (baseText === undefined || headText === undefined) return false
  const [base, head] = [jsonLines([baseText])?.[0], jsonLines([headText])?.[0]]
  return movesOnePlugin(base, head)
}
