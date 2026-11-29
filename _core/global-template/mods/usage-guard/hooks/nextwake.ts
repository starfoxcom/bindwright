import type { ArmedWake, NextWake, PauseArm } from '../types'
import { armFor, isArmFor, limitName, type Pause, resetKey } from './plan'

/**
 * This session's next wake: the arm the person set, or the pause's resume of the work this session saved,
 * whichever comes first. Each still fires at its own time; this names the one the row and the facts line show.
 * An arm for the pause's own reset, one moved onto its wake, or one due while the pause still holds (it moves onto
 * the pause's wake when it comes due) resumes with the pause, at the pause's wake. The pause alone resumes no
 * session that saved no work, and a cancelled resume resumes nothing.
 */
export function nextWake(
  arm: ArmedWake | null,
  own: PauseArm | null,
  pause: Pause | undefined,
  now: number,
): NextWake | null {
  const live = pause?.status === 'active' && pause.wakeAt > now ? pause : undefined
  const ownWake = live && own && !own.isDeclined && own.hasWork && own.key === resetKey(live) ? own.wakeAt : undefined
  const armWake = arm && arm.wakeAt > now ? arm : undefined
  if (armWake && (ownWake === undefined || armWake.wakeAt <= ownWake)) {
    const isInside = live !== undefined && armWake.wakeAt < live.wakeAt
    const isWithPause = isInside || armWake.override?.by === 'pause' || (live !== undefined && isArmFor(armWake, live))
    const wakeAt = isInside && live ? live.wakeAt : armWake.wakeAt
    const waitsFor = isWithPause ? 'with the pause' : armFor(armWake.kind)
    const reason = armWake.reason ? { reason: armWake.reason } : {}
    return { wakeAt, waitsFor, isWithPause, isSetByPause: false, ...reason }
  }
  if (live && ownWake !== undefined) {
    return { wakeAt: ownWake, waitsFor: `after the ${limitName(live)} reset`, isWithPause: true, isSetByPause: true }
  }
  return null
}
