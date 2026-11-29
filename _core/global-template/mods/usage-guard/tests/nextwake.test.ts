import { expect, test } from 'claude-code/testing'
import { nextWake } from '../hooks/nextwake'
import type { Pause } from '../hooks/plan'
import type { ArmedWake, NextWake, PauseArm } from '../types'
import { KEY, NOW, RESET, WAKE } from './world'

// The one wake a session's row and the facts line name, read alone: NOW is two hours before the 5-hour reset.

const HOUR = 3_600_000
const PAUSE: Pause = {
  status: 'active',
  kinds: ['five_hour'],
  percentUsed: 95,
  resetsAt: RESET,
  wakeAt: WAKE,
  triggeredBy: 'a',
}
const OWN: PauseArm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: true }
const clockArm = (wakeAt: number): ArmedWake => ({ kind: 'clock', resetsAt: '', wakeAt, reason: 'check CI' })
// Only the pause's own resume is set by the pause: an arm the person set stays theirs, moved onto the pause or not.
const AT_PAUSE = { wakeAt: WAKE, waitsFor: 'after the 5-hour reset', isWithPause: true, isSetByPause: true }
const armRow = (wakeAt: number, waitsFor: string, isWithPause: boolean) => ({
  wakeAt,
  waitsFor,
  isWithPause,
  isSetByPause: false,
  reason: 'check CI',
})
const withPause = (wakeAt: number) => armRow(wakeAt, 'with the pause', true)
const ownTime = (wakeAt: number) => armRow(wakeAt, 'at the time you set', false)

type Row = [string, ArmedWake | null, PauseArm | null, Pause | undefined, NextWake | null]
const ROWS: Row[] = [
  ['nothing armed, no pause', null, null, undefined, null],
  ['an arm alone, at its own time', clockArm(NOW + HOUR), null, undefined, ownTime(NOW + HOUR)],
  ['an arm whose time passed is no longer ahead', clockArm(NOW - 1), null, undefined, null],
  ['a plain pause resumes the saved work at its wake', null, OWN, PAUSE, AT_PAUSE],
  ['a pause resumes no session that saved no work', null, { ...OWN, hasWork: false }, PAUSE, null],
  ['a cancelled resume resumes nothing', null, { ...OWN, isDeclined: true }, PAUSE, null],
  ['a resume for another reset is not this pause', null, { ...OWN, key: '1' }, PAUSE, null],
  ['a pause that ended holds no resume', null, OWN, { ...PAUSE, status: 'done' }, null],
  // It moves onto the pause's wake when it comes due, so that is when the session resumes.
  ['an arm due inside the pause resumes with it', clockArm(NOW + HOUR), OWN, PAUSE, withPause(WAKE)],
  ['an arm due inside the pause, no saved work', clockArm(NOW + HOUR), null, PAUSE, withPause(WAKE)],
  ['an arm after the pause waits behind its resume', clockArm(WAKE + HOUR), OWN, PAUSE, AT_PAUSE],
  ['an arm after the pause is next once no resume stands', clockArm(WAKE + HOUR), null, PAUSE, ownTime(WAKE + HOUR)],
  [
    'an arm for the pause reset resumes with it',
    { kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE, reason: 'check CI' },
    OWN,
    PAUSE,
    withPause(WAKE),
  ],
  [
    'an arm moved onto the pause resumes with it',
    { ...clockArm(WAKE), override: { by: 'pause' } },
    null,
    PAUSE,
    withPause(WAKE),
  ],
  [
    'after a switch, an arm held for a lift keeps its own time',
    { ...clockArm(WAKE + HOUR), override: { by: 'switch', key: KEY } },
    null,
    { ...PAUSE, status: 'done', isAccountLift: true, wakeAt: NOW },
    ownTime(WAKE + HOUR),
  ],
]
for (const [name, arm, own, pause, expected] of ROWS) {
  test(`next wake: ${name}`, () => {
    expect(nextWake(arm, own, pause, NOW)).toEqual(expected)
  })
}
