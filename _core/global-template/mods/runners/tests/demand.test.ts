import { expect, test } from 'claude-code/testing'
import { countActiveRuns, decideDemand, type Demand, type DemandRecord, newerDemand } from '../hooks/demand'
import { IDLE_STOP_MS, isCheckDue, isHeldOff, START_AGAIN_MS } from '../hooks/demand'

const NOW = Date.UTC(2027, 0, 1, 12)
const HOUR_MS = 3_600_000
const OFF: Demand = { activeRuns: 1, busy: 0, isShort: true, isOn: false, isHeld: false }
const IDLE: Demand = { activeRuns: 0, busy: 0, isShort: false, isOn: true, isHeld: false }

const MINUTE_MS = 60_000
/** Ten quiet minutes with a check every minute, the last of them a minute ago. */
const WAITED = { idleSince: NOW - IDLE_STOP_MS, idleSeenAt: NOW - MINUTE_MS }

const CHOICES: [string, Partial<Demand>, Partial<DemandRecord>, 'start' | 'stop' | undefined][] = [
  ['work waits and the set is off', OFF, {}, 'start'],
  ['work waits and one of its runners went off', { ...OFF, isOn: true, busy: 1 }, {}, 'start'],
  ['work waits, and whether a job runs could not be read', { ...OFF, busy: undefined }, {}, 'start'],
  ['work waits and every runner is on', { ...OFF, isOn: true, isShort: false }, {}, undefined],
  ['work waits and the set is held off', { ...OFF, isHeld: true }, {}, undefined],
  ['work waits just before the next start is due', OFF, { startedAt: NOW - START_AGAIN_MS + 1 }, undefined],
  ['work waits once the next start is due', OFF, { startedAt: NOW - START_AGAIN_MS }, 'start'],
  ['work waits and the clock was set back after the last start', OFF, { startedAt: NOW + HOUR_MS }, 'start'],
  ['no work, seen for the first time', IDLE, {}, undefined],
  ['no work just before the wait is over', IDLE, { ...WAITED, idleSince: NOW - IDLE_STOP_MS + 1 }, undefined],
  ['no work once the wait is over', IDLE, WAITED, 'stop'],
  ['no work, and no check for an hour', IDLE, { idleSince: NOW - 2 * HOUR_MS, idleSeenAt: NOW - HOUR_MS }, undefined],
  ['no work, and the clock was set back meanwhile', IDLE, { ...WAITED, idleSeenAt: NOW + 1 }, undefined],
  ['no work listed, but a runner is busy', { ...IDLE, busy: 1 }, WAITED, undefined],
  ['no work and the set is off', { ...IDLE, isOn: false }, WAITED, undefined],
  ['the runs could not be read', { ...IDLE, activeRuns: undefined }, WAITED, undefined],
  ['the runners could not be read', { ...IDLE, busy: undefined }, WAITED, undefined],
]
for (const [name, demand, record, action] of CHOICES) {
  test(`on demand: ${name}`, () => {
    const last = { checkedAt: NOW - MINUTE_MS, ...record }
    expect(decideDemand({ ...IDLE, ...demand }, last, NOW, MINUTE_MS).action).toBe(action)
  })
}

const WORK: [string, Partial<Demand>][] = [
  ['a run', { activeRuns: 1 }],
  ['a busy runner while the runs could not be read', { activeRuns: undefined, busy: 1 }],
  ['a run while the runners could not be read', { activeRuns: 1, busy: undefined }],
]
for (const [name, work] of WORK) {
  test(`on demand: ${name} between two quiet checks starts the wait over`, () => {
    const worked = decideDemand({ ...IDLE, ...work }, { checkedAt: NOW - MINUTE_MS, ...WAITED }, NOW, MINUTE_MS).record
    const after = decideDemand(IDLE, worked, NOW + MINUTE_MS, MINUTE_MS)

    expect([after.action, after.record.idleSince]).toEqual([undefined, NOW + MINUTE_MS])
  })
}

test('on demand: with a check every ten minutes the wait still ends', () => {
  const quiet = decideDemand(IDLE, undefined, NOW, IDLE_STOP_MS).record
  expect(decideDemand(IDLE, quiet, NOW + IDLE_STOP_MS, IDLE_STOP_MS).action).toBe('stop')
})

test('a set is held off by the last press, or by a hold file written after it', () => {
  const cases: [name: string, held: boolean, expected: boolean][] = [
    ['no press and no file', isHeldOff(undefined, undefined), false],
    ['Stop', isHeldOff({ isHeld: true, at: 5 }, undefined), true],
    ['Start', isHeldOff({ isHeld: false, at: 5 }, undefined), false],
    ['a file and no press', isHeldOff(undefined, 5), true],
    ['Start with the file there', isHeldOff({ isHeld: false, at: 9, fileAt: 5 }, 5), false],
    ['the file written again after Start', isHeldOff({ isHeld: false, at: 9, fileAt: 5 }, 6), true],
    ['a file from before a Start that could not see it', isHeldOff({ isHeld: false, at: 9, fileAt: null }, 5), false],
    ['a file from after a Start that could not see it', isHeldOff({ isHeld: false, at: 9, fileAt: null }, 10), true],
  ]
  for (const [name, held, expected] of cases) expect([name, held]).toEqual([name, expected])
})

test("the newer of the shared record and the session's own is used", () => {
  const own = { checkedAt: NOW }
  expect(newerDemand(undefined, own)).toBe(own)
  expect(newerDemand('broken', own)).toBe(own)
  expect(newerDemand({ checkedAt: NOW - 1 }, own)).toBe(own)
  expect(newerDemand({ checkedAt: NOW + 1, startedAt: NOW }, own)).toEqual({ checkedAt: NOW + 1, startedAt: NOW })
  expect(newerDemand(undefined, undefined)).toBeUndefined()
})

test('a run counts as work until it is 48 hours old, and an empty answer is none', () => {
  const at = (hours: number) => new Date(NOW - hours * HOUR_MS).toISOString()

  expect(countActiveRuns(`${at(0)}\r\n${at(47.9)}\n${at(48)}\n${at(1200)}\n`, NOW)).toBe(2)
  expect(countActiveRuns('', NOW)).toBe(0)
})

test('one session asks a minute, and a clock set back does not stop the asking', () => {
  const due = [undefined, 30_000, 60_000, -HOUR_MS].map(ago =>
    isCheckDue(ago === undefined ? undefined : { checkedAt: NOW - ago }, NOW),
  )

  expect(due).toEqual([true, false, true, true])
})
