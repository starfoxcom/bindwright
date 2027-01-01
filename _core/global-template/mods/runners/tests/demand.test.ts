import { expect, test } from 'claude-code/testing'
import { countActiveRuns, decideDemand, type Demand, type DemandRecord } from '../hooks/demand'
import { IDLE_STOP_MS, isCheckDue, START_AGAIN_MS } from '../hooks/demand'

const NOW = Date.UTC(2027, 0, 1, 12)
const HOUR_MS = 3_600_000
const OFF: Demand = { activeRuns: 1, busy: 0, isShort: true, isOn: false, isHeld: false }
const IDLE: Demand = { activeRuns: 0, busy: 0, isShort: false, isOn: true, isHeld: false }

const CHOICES: [string, Partial<Demand>, Partial<DemandRecord>, 'start' | 'stop' | undefined][] = [
  ['work waits and the set is off', OFF, {}, 'start'],
  ['work waits and one of its runners went off', { ...OFF, isOn: true, busy: 1 }, {}, 'start'],
  ['work waits and every runner is on', { ...OFF, isOn: true, isShort: false }, {}, undefined],
  ['work waits and someone pressed Stop', { ...OFF, isHeld: true }, {}, undefined],
  ['work waits just before the next start is due', OFF, { startedAt: NOW - START_AGAIN_MS + 1 }, undefined],
  ['work waits once the next start is due', OFF, { startedAt: NOW - START_AGAIN_MS }, 'start'],
  ['no work, seen for the first time', IDLE, {}, undefined],
  ['no work just before the wait is over', IDLE, { idleSince: NOW - IDLE_STOP_MS + 1 }, undefined],
  ['no work once the wait is over', IDLE, { idleSince: NOW - IDLE_STOP_MS }, 'stop'],
  ['no work listed, but a runner is busy', { ...IDLE, busy: 1 }, { idleSince: NOW - IDLE_STOP_MS }, undefined],
  ['no work and the set is off', { ...IDLE, isOn: false }, { idleSince: NOW - IDLE_STOP_MS }, undefined],
  ['the runs could not be read', { ...IDLE, activeRuns: undefined }, { idleSince: NOW - IDLE_STOP_MS }, undefined],
  ['the runners could not be read', { ...IDLE, busy: undefined }, { idleSince: NOW - IDLE_STOP_MS }, undefined],
]
for (const [name, demand, record, action] of CHOICES) {
  test(`on demand: ${name}`, () => {
    expect(decideDemand({ ...IDLE, ...demand }, { checkedAt: NOW - 60_000, ...record }, NOW).action).toBe(action)
  })
}

test('on demand: work between two quiet spells starts the wait over', () => {
  const quiet = decideDemand(IDLE, undefined, NOW).record
  const worked = decideDemand({ ...IDLE, activeRuns: 1 }, quiet, NOW + 60_000).record
  const after = decideDemand(IDLE, worked, NOW + IDLE_STOP_MS)

  expect([after.action, after.record.idleSince]).toEqual([undefined, NOW + IDLE_STOP_MS])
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
