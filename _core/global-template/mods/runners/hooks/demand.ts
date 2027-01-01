// When a set of runners marked `onDemand` starts and stops by itself: on while its repos have work, off once they
// have had none for a while. The choice only; register.tsx reads GitHub and runs the commands.

const HOUR_MS = 3_600_000
/** A run can stay queued or in progress for good on GitHub, so an older one is no work. */
const STALE_RUN_MS = 48 * HOUR_MS
/** How long a set has no work and no busy runner before it stops. */
export const IDLE_STOP_MS = 10 * 60_000
/** How long after a start the next one waits, so a runner that never comes up is not started every minute. */
export const START_AGAIN_MS = 10 * 60_000
/** A check by another session this recent counts for this one too. */
const SHARED_CHECK_MS = 45_000

/** What every session on the computer knows of one set, under its label in the mod store. */
export type DemandRecord = { checkedAt: number; idleSince?: number; startedAt?: number }

export type Demand = {
  /** Queued and running workflow runs; undefined when a read failed. */
  activeRuns: number | undefined
  /** Runners with a job; undefined when a read failed. */
  busy: number | undefined
  /** Some runner of the set is offline on GitHub, or the set is off here. */
  isShort: boolean
  /** The set runs here. */
  isOn: boolean
  /** Someone pressed Stop, and nobody Start since. */
  isHeld: boolean
}

/** How many of the runs, given by when each last started (one ISO time a line), count as work. */
export function countActiveRuns(startTimes: string, now: number): number {
  const times = startTimes.split(/\r?\n/).map(line => Date.parse(line.trim()))
  return times.filter(time => now - time < STALE_RUN_MS).length
}

/** The labels held off, from `held.json`: `{"my-game": true}`. No text is none; undefined when it does not parse,
 * as while a script writes it. */
export function parseHeld(text: string): string[] | undefined {
  // A file PowerShell wrote can open with a byte order mark.
  const json = text.replace(/^\uFEFF/, '').trim()
  if (json === '') return []
  try {
    const held: unknown = JSON.parse(json)
    if (typeof held !== 'object' || held === null || Array.isArray(held)) return undefined
    return Object.entries(held).flatMap(([label, isHeld]) => (isHeld === true ? [label.toLowerCase()] : []))
  } catch {
    return undefined
  }
}

/** `held.json` with one label held or let go, written over a file that does not parse. */
export function withHold(text: string, label: string, isHeld: boolean): string {
  const name = label.toLowerCase()
  const others = (parseHeld(text) ?? []).filter(held => held !== name)
  const held = isHeld ? [...others, name] : others
  return `${JSON.stringify(Object.fromEntries(held.map(each => [each, true])), null, 2)}\n`
}

/** The newer of the shared record and this session's own, for when the shared store fails. */
export function newerDemand(stored: unknown, own: DemandRecord | undefined): DemandRecord | undefined {
  const shared = stored as DemandRecord | undefined
  if (typeof shared?.checkedAt !== 'number') return own
  return own && own.checkedAt > shared.checkedAt ? own : shared
}

/** Whether this session asks GitHub now, or goes by another session's check. */
export function isCheckDue(record: DemandRecord | undefined, now: number): boolean {
  return record === undefined || Math.abs(now - record.checkedAt) >= SHARED_CHECK_MS
}

/** What to do with a set, and the record to share. A failed read changes nothing but the time of the check. */
export function decideDemand(
  demand: Demand,
  record: DemandRecord | undefined,
  now: number,
): { action?: 'start' | 'stop'; record: DemandRecord } {
  const { activeRuns, busy, isShort, isOn, isHeld } = demand
  const kept = { ...record, checkedAt: now }
  if (activeRuns === undefined || busy === undefined) return { record: kept }
  if (activeRuns > 0) {
    const isStartDue = now - (record?.startedAt ?? -Infinity) >= START_AGAIN_MS
    const isStarting = isShort && !isHeld && isStartDue
    const next = { ...kept, idleSince: undefined }
    return isStarting ? { action: 'start', record: { ...next, startedAt: now } } : { record: next }
  }
  if (!isOn || busy > 0) return { record: { ...kept, idleSince: undefined } }
  const idleSince = record?.idleSince ?? now
  return now - idleSince >= IDLE_STOP_MS
    ? { action: 'stop', record: { ...kept, idleSince: undefined } }
    : { record: { ...kept, idleSince } }
}
