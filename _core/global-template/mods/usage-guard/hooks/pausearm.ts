import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { PauseArm, SavedWork } from '../types'
import { readMark } from './armstore'
import { tryClaim } from './claims'
import { dataDir, readPause } from './files'
import { live } from './live'
import { isDisarmedByAll, type Pause, resetKey } from './plan'
import { parseSaved, SAVED_FILE } from './saved'

// This session's own resume at a pause's wake: the pause arms every session it holds, and a disarm here cancels
// this session's resume alone. It is kept apart from the arm set by hand, which says when the person wants the
// session back. It lives in plugin state, so a hot reload keeps it, and in the session's pause claim folder
// (`claims/<reset>-<session>/arm.json`), so a restart finds it; a session that met the pause under an earlier
// version has the claim and no file, and is armed when it next sees the pause.

const pauseArm = atom({ plugin: 'usage-guard', key: 'pauseArm' } as const, null)

async function pauseArmPath($: EngineInterface, key: string, session?: string): Promise<string> {
  return `${await dataDir($)}/claims/${key}-${session ?? (await $.session.id())}/arm.json`
}

/** The saved copy: undefined when there is none (never armed, or met under an earlier version), null when it cannot
 * be read, which leaves the session un-armed, as a saved hand arm that cannot be read does. */
export async function readSavedPauseArm($: EngineInterface, key: string, session?: string) {
  const text = await $.fs.read(await pauseArmPath($, key, session)).catch(() => undefined)
  if (text === undefined) return undefined
  try {
    const arm = JSON.parse(String(text)) as PauseArm | null
    return arm && arm.key === key && typeof arm.wakeAt === 'number' ? arm : null
  } catch {
    return null
  }
}

/** The note a session wrote at the wrap-up for this reset, read from its saved resume, which a lift or a
 * switch that ended the resume in state leaves on disk. Undefined when it wrote none or cancelled the resume. */
export async function savedNote($: EngineInterface, key: string, session?: string): Promise<string | undefined> {
  const arm = await readSavedPauseArm($, key, session)
  return arm && !arm.isDeclined && arm.note ? arm.note : undefined
}

/** Whether a session cancelled its resume at this pause's wake: its saved work is then offered to no other session. */
export async function isPauseResumeDeclined($: EngineInterface, key: string, session: string): Promise<boolean> {
  return Boolean((await readSavedPauseArm($, key, session))?.isDeclined)
}

/** Whether another session's saved work may be taken: it is on record, and its session did not cancel its resume.
 * Every path that takes such work asks this, so a cancel holds on each of them. */
export async function isOpenToTake($: EngineInterface, record: SavedWork | undefined): Promise<boolean> {
  return record !== undefined && !(await isPauseResumeDeclined($, record.key, record.session))
}

async function savePauseArm($: EngineInterface, arm: PauseArm): Promise<void> {
  await update($, pauseArm, () => arm)
  // Under this session's id, for a restart, and under the one it was first filed under, where the offer of its saved
  // work looks. A claim folder the helper could not make leaves the arm in state alone, as before saved arms existed.
  const me = await $.session.id()
  for (const session of new Set([me, arm.session ?? me])) {
    const there = await readSavedPauseArm($, arm.key, session)
    // A cancel saved there stands: no later save, from either session, undoes it.
    if (!arm.isDeclined && there?.isDeclined) continue
    // The earlier session's copy keeps its own record of work: what this session did after a /clear is its own.
    // The note is the wrap-up's, not the session's: the newest one written, so a take-over of its work reads it.
    const note = arm.note ?? there?.note
    const copy = session === me ? arm : { ...arm, hasWork: Boolean(there?.hasWork), workedIn: there?.workedIn, note }
    await $.fs.write(await pauseArmPath($, arm.key, session), JSON.stringify(copy, null, 2)).catch(() => undefined)
  }
}

export async function readPauseArm($: EngineInterface): Promise<PauseArm | null> {
  return read($, pauseArm)
}

/**
 * Whether the arm's work resumes here at the wake. The work this session recorded is its own; an arm carried over a
 * /clear also takes the earlier session's saved work while that is open to take and its resume claim is won here.
 */
export async function ownsArmWork($: EngineInterface, pause: Pause, arm: PauseArm | undefined): Promise<boolean> {
  if (!arm?.hasWork) return false
  const me = await $.session.id()
  // Only the ids decide: `hasWork` joins every session's work, and an arm saved before the ids existed has none.
  const hasOwn = Boolean(arm.workedIn?.includes(me))
  if (!arm.session || arm.session === me) return hasOwn
  const savedAt = `${await dataDir($)}/claims/work-${resetKey(pause)}-${arm.session}/${SAVED_FILE}`
  const isOpen = await isOpenToTake($, parseSaved(String(await $.fs.read(savedAt).catch(() => ''))))
  const isTaken = isOpen && (await tryClaim($, `resume-${resetKey(pause)}-${arm.session}`)) === true
  return isTaken || hasOwn
}

/** This session's standing resume at `pause`'s wake, as it is now: what a wake reads when another timer fired first. */
export async function pauseArmFor($: EngineInterface, pause: Pause): Promise<PauseArm | undefined> {
  const current = await read($, pauseArm)
  return current?.key === resetKey(pause) && !current.isDeclined ? current : undefined
}

/**
 * Arms this session for the pause's wake, or follows the pause to a later wake when another session extended it.
 * A declined arm stays declined: the pause never undoes the person's cancel, after a /clear or a restart either.
 */
export async function armForPause(
  $: EngineInterface,
  pause: Pause,
  hasWork: boolean,
  onWake: (resetsAt: string, arm: PauseArm) => Promise<void>,
): Promise<void> {
  const key = resetKey(pause)
  const now = await $.clock.now()
  const held = await read($, pauseArm)
  const found = held?.key === key ? held : await readSavedPauseArm($, key)
  // A saved copy that cannot be read leaves the session un-armed.
  if (found === null) return
  const fresh: PauseArm = { key, resetsAt: pause.resetsAt, wakeAt: pause.wakeAt, setAt: now, hasWork }
  const arm = found ?? { ...fresh, session: await $.session.id() }
  if (arm.isDeclined) return keepDeclined($, arm, held)
  if (isDisarmedByAll(arm, await readMark($, 'disarm'))) return void (await declinePauseArm($))
  // Each session that worked under the arm adds its own id, so a /clear never hides whose work it records.
  const me = await $.session.id()
  const workedIn = hasWork && !arm.workedIn?.includes(me) ? [...(arm.workedIn ?? []), me] : arm.workedIn
  const next = { ...arm, resetsAt: pause.resetsAt, wakeAt: pause.wakeAt, hasWork: Boolean(arm.hasWork || hasWork) }
  if (workedIn) next.workedIn = workedIn
  if (JSON.stringify(next) !== JSON.stringify(held)) await savePauseArm($, next)
  // Against this module's own timer: after a hot reload the shared state may already hold a wake set by the other.
  if (live.wakeTimer && live.wakeTimerAt === next.wakeAt) return
  live.wakeTimer?.cancel()
  live.wakeTimerAt = next.wakeAt
  live.wakeTimer = $.clock.after(Math.max(0, next.wakeAt - now), () => {
    live.wakeTimer = undefined
    void wakeFromPause($, next, onWake).catch(() => undefined)
  })
}

// A cancelled resume found in state is saved under this session's id too, so a restart after a /clear keeps it.
async function keepDeclined($: EngineInterface, arm: PauseArm, held: PauseArm | null): Promise<void> {
  if (held?.key !== arm.key) return void (await update($, pauseArm, () => arm))
  if ((await readSavedPauseArm($, arm.key)) === undefined) await savePauseArm($, arm)
}

// At the wake this timer was set for: unless a disarm of every session came after it, the pause resumes this session.
// It hands on the arm, whose record of work outlives a wrap-up that never filed its own claim.
async function wakeFromPause(
  $: EngineInterface,
  arm: PauseArm,
  onWake: (resetsAt: string, arm: PauseArm) => Promise<void>,
) {
  const current = await read($, pauseArm)
  if (current?.key !== arm.key || current.wakeAt !== arm.wakeAt || current.isDeclined) return
  if (isDisarmedByAll(current, await readMark($, 'disarm'))) return declinePauseArm($)
  await update($, pauseArm, () => null)
  await onWake(arm.resetsAt, current)
}

/** Ends this session's resume now that the pause's wake came early: the arm it ended, or undefined. */
export async function takePauseArm($: EngineInterface, pause: Pause): Promise<PauseArm | undefined> {
  const current = await read($, pauseArm)
  if (current?.key !== resetKey(pause) || current.isDeclined) return undefined
  live.wakeTimer?.cancel()
  live.wakeTimer = undefined
  // Saved under this session's id first, so its note stays readable where an arm held for a later lift
  // looks, even after a /clear moved this session off the id it was noted under.
  await savePauseArm($, current)
  await update($, pauseArm, () => null)
  return current
}

/** Keeps the wrap-up's note on this session's own resume, apart from any arm the person set; false when none stands. */
export async function notePauseArm($: EngineInterface, note: string): Promise<boolean> {
  const current = await read($, pauseArm)
  if (!current || current.isDeclined) return false
  // Only while the pause it answers still holds, and no cancel of every session came after the arm.
  const pause = await readPause($)
  if (pause?.status !== 'active' || resetKey(pause) !== current.key) return false
  if (isDisarmedByAll(current, await readMark($, 'disarm'))) return false
  await savePauseArm($, { ...current, note })
  return true
}

/** Owes this session's compaction to `pause`'s wake, where the new window pays for it; false when no resume stands. */
export async function owePauseCompaction($: EngineInterface, pause: Pause): Promise<boolean> {
  const current = await read($, pauseArm)
  if (!current || current.isDeclined || current.key !== resetKey(pause)) return false
  await savePauseArm($, { ...current, compactOwedIn: await $.session.id() })
  return true
}

// While a wake pays its owed compaction (compacting.ts), its resume is out of state and waits on disk.
const wakeCompact = atom({ plugin: 'usage-guard', key: 'wakeCompact' } as const, null)

async function resumeBeingPaid($: EngineInterface): Promise<PauseArm | null | undefined> {
  const lease = await read($, wakeCompact)
  return lease && !lease.isPaid ? readSavedPauseArm($, lease.key) : undefined
}

/** Whether the person cancelled this session's resume at `pause`'s wake, here or for every session, read from disk:
 * what a wake checks again after its compaction, before it resumes anything. */
export async function isPauseResumeCancelled($: EngineInterface, pause: Pause, arm: PauseArm): Promise<boolean> {
  if (await isPauseResumeDeclined($, resetKey(pause), await $.session.id())) return true
  return isDisarmedByAll(arm, await readMark($, 'disarm'))
}

/** Cancels this session's resume at the pause's wake, also while the wake pays its compaction; the arm it declines,
 * or undefined when none stood. */
export async function declinePauseArm($: EngineInterface): Promise<PauseArm | undefined> {
  const current = (await read($, pauseArm)) ?? (await resumeBeingPaid($))
  if (!current || current.isDeclined) return undefined
  live.wakeTimer?.cancel()
  live.wakeTimer = undefined
  await savePauseArm($, { ...current, isDeclined: true })
  return current
}

