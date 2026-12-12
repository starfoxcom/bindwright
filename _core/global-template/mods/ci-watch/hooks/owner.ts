import type { Watch } from '../types'
import { isJudgedPass } from './checks'
import { stepBackOf } from './rounds'
import type { EngineInterface } from 'claude-code'

// A hot reload loads the mod again but leaves the earlier instance's timer (and old code) running beside
// the new one, and a resumed session goes on under an id whose owner file names the process that ran it
// before. Each instance's name starts with when it loaded, and the newest load owns the session: one that
// finds an older name in the owner file takes the session over, one that finds a newer name is retired
// (it stops polling and its hooks pass through). A file, not a global, because instances do not share
// one. An unreadable file retires none.
const LOADED_AT = Date.now()
/** This load's name: when it loaded, then a random tag. */
export const INSTANCE = `${LOADED_AT}-${Math.random().toString(36).slice(2)}`

/** Who the owner file names for the session's current id, as seen by this instance. */
export type Owner = 'this' | 'older' | 'newer' | 'none'

async function ownerFile($: EngineInterface, folder: string): Promise<string> {
  return `${folder}/${await $.session.id()}.owner`
}

/** Names this instance as the owner of the session's current id, in `folder` (which must exist). */
export async function claim($: EngineInterface, folder: string): Promise<void> {
  try {
    await $.fs.write(await ownerFile($, folder), INSTANCE)
  } catch {
    // No owner file: every instance stays active, as before.
  }
}

// Who the owner file names, and the version it stood at before that read (stat first, then read), so a
// takeover writes only over the name it judged. No version on a build before Claude Code 2.1.334, or when
// the stat fails: the takeover is then a plain write.
async function readOwner($: EngineInterface, file: string): Promise<{ owner: Owner; version?: number }> {
  try {
    const version = (await $.fs.stat(file).catch(() => undefined))?.version
    const owner = String(await $.fs.read(file)).trim()
    if (owner === '') return { owner: 'none', version }
    if (owner === INSTANCE) return { owner: 'this', version }
    return { owner: Number(owner.split('-')[0]) < LOADED_AT ? 'older' : 'newer', version }
  } catch {
    return { owner: 'none' }
  }
}

// Replaces an older owner's name with this one's, only while the file still holds the name that was read:
// two instances that both read the same older name never both win, and a newer load's claim written in
// between is never overwritten. False when the file moved meanwhile.
async function takeOver($: EngineInterface, file: string, version: number | undefined): Promise<boolean> {
  try {
    if (version === undefined) return (await $.fs.write(file, INSTANCE), true)
    return (await $.fs.write(file, INSTANCE, { ifVersion: version })).isSet
  } catch {
    return false
  }
}

/**
 * Who owns the session's current id once this instance has taken over from an older owner, if the file
 * named one. A takeover that misses reads the file again, so a newer load that claimed meanwhile retires
 * this instance; an older name read again waits for the next check. An unreadable or empty file names nobody.
 */
export async function ownerAfterTakeover($: EngineInterface, folder: string): Promise<Owner> {
  const file = await ownerFile($, folder)
  const seen = await readOwner($, file)
  if (seen.owner !== 'older' || (await takeOver($, file, seen.version))) return seen.owner
  return (await readOwner($, file)).owner
}

/** What the instance holds in memory about the session's watches, kept in the mod's live state. */
export interface Memory {
  watches: Watch[]
  /** The session id whose state file the watches in memory were loaded from or saved to. */
  stateId: string | undefined
  isUnsaved: boolean
  generation: number
}

/**
 * When the session goes on under another id (a resume), joins the watches saved under that id into memory,
 * and marks memory unsaved, so the next poll keeps it and the next save writes both. For a PR both hold,
 * the copy further along wins: the saved one when it settled the same head (it may hold a wake not yet
 * sent), this load's otherwise. Returns whether it joined anything. Called from the entry check every hook
 * and poll passes, before anything changes memory.
 */
export async function followId($: EngineInterface, folder: string, memory: Memory): Promise<boolean> {
  const id = await $.session.id()
  if (memory.stateId === undefined || memory.stateId === id) return false
  let saved: Watch[] = []
  try {
    saved = (JSON.parse(String(await $.fs.read(`${folder}/${id}.json`))) as { watches?: Watch[] }).watches ?? []
  } catch {
    // No file under that id: nothing to join.
  }
  const prOf = (w: Watch) => `${w.repo}#${w.number}`
  const savedByPr = new Map(saved.map(w => [prOf(w), w]))
  const own = memory.watches.map(w => {
    const there = savedByPr.get(prOf(w))
    if (!there || there.headSha !== w.headSha || !there.outcome || w.outcome) return w
    // A step back latched in memory stays unless the saved copy went green, which ends it.
    if (isJudgedPass(there)) return there
    return w.stepBackTopics ? { ...there, ...stepBackOf(w) } : there
  })
  const ownPrs = new Set(own.map(prOf))
  memory.watches = [...saved.filter(w => !ownPrs.has(prOf(w))), ...own]
  memory.stateId = id
  memory.isUnsaved = true
  memory.generation++
  return true
}
