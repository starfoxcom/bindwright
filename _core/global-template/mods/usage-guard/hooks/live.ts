import type { Timer } from 'claude-code'

import type { Pause } from './plan'
import type { Zone } from './texts'

/** register.tsx's module state: a hot reload starts it over, which is safe because the pause lives in a file. */
export type Live = {
  zone: Zone
  isTurnRunning: boolean
  /** The module's one start (settings, zone, saved arm, timers), awaited by every hook that needs it. */
  started?: Promise<void>
  /** The session id whose tool calls changed something: a /clear goes on under a new id with none. */
  workSession?: string
  isStatusShown: boolean
  /** The wake this session is armed for (`armedWake`), by hand or by a pause, counting down in this module. */
  armTimer?: Timer
  /** This session's resume at the pause's wake (`pauseArm`), kept apart from the arm set by hand. */
  wakeTimer?: Timer
  /** The wake `wakeTimer` is set for, in ms. */
  wakeTimerAt?: number
  /** A wrap-up due when the running turn ends: the pause it is for. */
  pendingWrapUp?: Pause
  /** A wrap-up started: once its turn ends, the session may compact before the pause. */
  compactAfterTurn?: Pause
  /** This module's own resume went out for the pause with this key: a compaction its refusal owed may follow. */
  resumedForKey?: string
  /** The arm tool asked to compact: it runs once the turn that called the tool ends. */
  isArmCompactOwed?: boolean
  /** How this session's last compaction went, with its time, for /usage-guard to repeat. */
  lastCompaction?: string
  /** A compaction that ran, waiting for the next reply's size: the size before it, and the paused-until text. */
  measuring?: { before?: number; pausedUntil?: string }
  /** Claims this module already holds or found taken, so a 60-second check spawns no helper. */
  handled: Set<string>
  wrapUpAt: number
  delayMinutes: number
  compactAbovePercent: number
  catchUpMinutes: number
  /** The folder for saved arms exists: made once per module load, before the first save. */
  isArmsDirMade: boolean
}

/** Runs the mod with its settings: the file's values over the options it loaded with. */
export function applyValues(live: Live, values: Record<string, unknown>): void {
  live.wrapUpAt = Number(values.wrapUpAt ?? 95)
  live.delayMinutes = Number(values.wakeDelayMinutes ?? 2)
  live.compactAbovePercent = Number(values.compactAbovePercent ?? 35)
  live.catchUpMinutes = Number(values.catchUpMinutes ?? 30)
}

/** The module state every hooks file of this mod shares; a hot reload starts it over. */
export const live: Live = newLive()

/** The state a fresh module load starts from. */
export function newLive(): Live {
  return {
    zone: { offsetMinutes: 0, name: 'UTC' },
    isTurnRunning: false,
    isStatusShown: false,
    handled: new Set(),
    wrapUpAt: 95,
    delayMinutes: 2,
    compactAbovePercent: 35,
    catchUpMinutes: 30,
    isArmsDirMade: false,
  }
}
