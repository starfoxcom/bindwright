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

/** Checks further apart than this, or than three intervals where that is longer, say nothing of the time between. */
const IDLE_GAP_MS = 5 * 60_000

/** What every session on the computer knows of one set, under its label in the mod store. */
export type DemandRecord = {
  checkedAt: number
  /** The first and the last of the checks in a row that found no work. */
  idleSince?: number
  idleSeenAt?: number
  /** The last start, by the mod or by the button. */
  startedAt?: number
}

/** The last press on a set's row, which every session goes by: Stop holds the set off until Start. */
export type HoldRecord = {
  isHeld: boolean
  /** When it was pressed, by the clock. */
  at: number
  /** When the set's hold file was last written, as the press found it: it holds the set only once written again.
   * null when the press could not read that, until a later check could. */
  fileAt?: number | null
}

export type Demand = {
  /** Queued and running workflow runs of the repos that answered; undefined when they have none and a read failed. */
  activeRuns: number | undefined
  /** Runners with a job, by the same rule; a repo that lists no runners counts as a failed read. */
  busy: number | undefined
  /** Some runner of the set is offline on GitHub, or the set is off here. */
  isShort: boolean
  /** The set runs here. */
  isOn: boolean
  isHeld: boolean
}

/** How many of the runs, given by when each last started (one ISO time a line), count as work. */
export function countActiveRuns(startTimes: string, now: number): number {
  const times = startTimes.split(/\r?\n/).map(line => Date.parse(line.trim()))
  return times.filter(time => now - time < STALE_RUN_MS).length
}

/** Whether one time is later than another. One ahead of now is from before the clock was set back, so it is earlier
 * than any that is not. */
function isLater(time: number, other: number, now: number): boolean {
  const isAhead = time > now
  return isAhead === other > now ? time > other : !isAhead
}

/** The newer of the stored press and this session's own; Stop when both are of the same moment. */
export function newerPress(stored: HoldRecord | undefined, own: HoldRecord, now: number): HoldRecord {
  if (!stored) return own
  if (stored.at === own.at) return own.isHeld && !stored.isHeld ? own : stored
  return isLater(own.at, stored.at, now) ? own : stored
}

/** Whether a set is held off: by the last press, or by a hold file written since. */
export function isHeldOff(press: HoldRecord | undefined, fileAt: number | undefined, now: number): boolean {
  if (press?.isHeld) return true
  if (fileAt === undefined) return false
  return press?.fileAt === null ? isLater(fileAt, press.at, now) : fileAt !== press?.fileAt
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

/** Whether a time lies within the last `ms`. One ahead of now, as after a clock set back, does not. */
const isWithin = (time: number | undefined, now: number, ms: number): boolean =>
  time !== undefined && time <= now && now - time < ms

/** What to do with a set, and the record to share. Work that one read shows counts whatever another read says;
 * that there is none counts only when every read answered. */
export function decideDemand(
  demand: Demand,
  record: DemandRecord | undefined,
  now: number,
  checkMs: number,
): { action?: 'start' | 'stop'; record: DemandRecord } {
  const { activeRuns, busy, isShort, isOn, isHeld } = demand
  const kept = { ...record, checkedAt: now }
  const notIdle = { ...kept, idleSince: undefined, idleSeenAt: undefined }
  if (activeRuns) {
    const isStarting = isShort && !isHeld && !isWithin(record?.startedAt, now, START_AGAIN_MS)
    return isStarting ? { action: 'start', record: { ...notIdle, startedAt: now } } : { record: notIdle }
  }
  if (busy || !isOn) return { record: notIdle }
  if (activeRuns === undefined || busy === undefined) return { record: kept }
  const isInRow = isWithin(record?.idleSeenAt, now, Math.max(IDLE_GAP_MS, 3 * checkMs))
  const idleSince = isInRow ? (record?.idleSince ?? now) : now
  return now - idleSince >= IDLE_STOP_MS
    ? { action: 'stop', record: notIdle }
    : { record: { ...kept, idleSince, idleSeenAt: now } }
}
