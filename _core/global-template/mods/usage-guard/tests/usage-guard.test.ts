import type { SessionRateLimit } from 'claude-code'
import { type Engine, expect, test } from 'claude-code/testing'
import type { Pause } from '../hooks/plan'
import { bringForward, type Fence, fenceAfter, fenceWith, isResetEarly, NO_WORK_REST, planArm } from '../hooks/plan'
import { unfenced } from '../hooks/plan'
import { stopCommandsFor } from '../hooks/rules'
import {
  ARM_FILE,
  cardOf,
  CLAIMS_DIR,
  doWork,
  endTurn,
  KEY,
  mountCard,
  NOW,
  PAUSE_FILE,
  pauseOf,
  registered,
  RESET,
  resumes,
  start,
  stopsRun,
  WAKE,
  world,
  type World,
  wrapUps,
} from './world'


// For tests that run hours or days of minute checks through the fake clock.
const LONG = { timeoutMs: 15_000 }

test('below the line nothing happens', async ($, on) => {
  const seen = world(on)
  await start($)
  await endTurn($)

  expect(pauseOf(seen)).toBeUndefined()
  expect(wrapUps(seen)).toEqual([])
})

test('the wrap-up runs no skill and asks the model only for a one-line note', async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'seven_day', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()

  expect(seen.commands.length).toBe(0)
  expect(wrapUps(seen)).toHaveLength(1)
  expect(wrapUps(seen)[0]).toContain('No commits, no summary, nothing else')
})

test("the wrap-up's one-line note comes back with the resume, once", LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()
  // The note turn: the one call the request asks the model for.
  await $.tool.call({ tool: 'mcp__usage-guard__note', note: 'fix the parser test, then push' } as never)
  await endTurn($)
  for (let left = WAKE - NOW; left > 0; left -= 10 * 60_000) await seen.clock.advance(Math.min(10 * 60_000, left))

  expect(resumes(seen)).toHaveLength(1)
  expect(resumes(seen)[0]).toContain('fix the parser test, then push')
})

test("an arm's reason and the wrap-up's note both come back at the same reset's wake", LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await endTurn($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h "read the trial results"' } as never)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()
  await $.tool.call({ tool: 'mcp__usage-guard__note', note: 'fix the parser test, then push' } as never)
  await endTurn($)
  for (let left = WAKE - NOW; left > 0; left -= 10 * 60_000) await seen.clock.advance(Math.min(10 * 60_000, left))

  expect(resumes(seen)).toHaveLength(1)
  expect(resumes(seen)[0]).toContain('read the trial results')
  expect(resumes(seen)[0]).toContain('fix the parser test, then push')
})

test("the wrap-up's note leaves an arm the person set as it was", LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  await $.tool.call({ tool: 'mcp__usage-guard__arm', at: '23:30', reason: 'read the trial results' } as never)
  const before = seen.files.get(ARM_FILE)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()
  await $.tool.call({ tool: 'mcp__usage-guard__note', note: 'fix the parser test, then push' } as never)

  expect(before).toContain('read the trial results')
  expect(seen.files.get(ARM_FILE)).toBe(before)
})

test('crossing the line wraps up, stops background work and resumes after the reset', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()

  const pause = pauseOf(seen)
  expect(pause?.status).toBe('active')
  expect(pause?.wakeAt).toBe(WAKE)
  // `work-`: it wrapped up with work, so it resumes by itself after the reset.
  expect(seen.claims).toEqual(
    new Set([`pause-${KEY}`, `${KEY}-sess-a`, `stop-${KEY}-c__repos_my-game`, `work-${KEY}-sess-a`]),
  )
  expect(stopsRun(seen)).toEqual(stopCommandsFor('C:/Repos/my-game').map(argv => [...argv]))
  expect(wrapUps(seen)).toHaveLength(1)
  expect(cardOf(seen)?.text).toContain('Fri 2026-10-02 12:02 (America/Phoenix)')

  // In 10-minute steps: one two-hour jump (thousands of 2-second ticks) stopped short of the wake on a slow
  // CI runner, about 10 s in (2026-10-08 and 2026-10-14).
  for (let left = WAKE - NOW; left > 0; left -= 10 * 60_000) await seen.clock.advance(Math.min(10 * 60_000, left))
  // The session goes on by itself: no /start-session, whose plan would wait for the person's OK.
  expect(resumes(seen)).toHaveLength(1)
  expect(resumes(seen)[0]).toContain('do not wait for a plan approval')
  // Only the plan approval is waived: the steps a project keeps for the person still wait for them.
  expect(resumes(seen)[0]).toContain("Every step the project's rules keep for the person")
  expect(resumes(seen)[0]).toContain('still stops and waits for them')
  expect(wrapUps(seen)).toHaveLength(1)
  expect(pauseOf(seen)?.status).toBe('done')
})

test('another session in the same project wraps up once and leaves the stop commands to the first', async ($, on) => {
  const seen = world(on)
  await start($)
  const other: Pause = {
    status: 'active',
    kinds: ['seven_day'],
    percentUsed: 97,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(other))
  // The first session already stopped this project.
  seen.claims.add(`stop-${KEY}-c__repos_my-game`)
  await doWork($)
  await seen.clock.advance(60_000)
  await endTurn($)

  expect(wrapUps(seen)).toHaveLength(1)
  expect(seen.claims).toEqual(new Set([`stop-${KEY}-c__repos_my-game`, `${KEY}-sess-a`, `work-${KEY}-sess-a`]))
  expect(pauseOf(seen)).toEqual(other)
})

test("a session opened during a pause in another project stops that project's work", async ($, on) => {
  const seen = world(on, 'C:/Repos/web-app')
  const pause: Pause = {
    status: 'active',
    kinds: ['five_hour'],
    percentUsed: 98,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  seen.claims.add(`stop-${KEY}-c__repos_my-game`)
  await start($)
  expect(seen.claims.has(`stop-${KEY}-c__repos_web-app`)).toBe(true)
})

test('two projects with the same folder name each stop their own work', async ($, on) => {
  const seen = world(on, 'D:/Clients/x/my-game')
  const pause: Pause = {
    status: 'active',
    kinds: ['five_hour'],
    percentUsed: 98,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  // C:/Repos/my-game already stopped its own work.
  seen.claims.add(`stop-${KEY}-c__repos_my-game`)
  await start($)
  expect(seen.claims.has(`stop-${KEY}-d__clients_x_my-game`)).toBe(true)
})

test('a pause another session wrote for an earlier reset is extended; each wraps up once', async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  const WEEKLY = '2026-10-03T19:00:00.000Z'
  // While this session claims its pause, another one writes its own for the 5-hour reset.
  const other: Pause = {
    status: 'active',
    kinds: ['five_hour'],
    percentUsed: 96,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-b',
  }
  seen.duringClaim = name => {
    if (name.startsWith('pause-')) seen.files.set(PAUSE_FILE, JSON.stringify(other))
  }
  seen.limits = [
    { kind: 'five_hour', percentUsed: 96, resetsAt: RESET },
    { kind: 'seven_day', percentUsed: 97, resetsAt: WEEKLY },
  ]
  await endTurn($)
  const joined = pauseOf(seen)
  expect(joined?.resetsAt).toBe(WEEKLY)
  expect(joined?.episode).toBe(RESET)
  expect(joined?.triggeredBy).toBe('sess-b')
  // Claims stay keyed on the first reset: the next checks wrap up nothing more.
  expect(seen.claims.has(`${KEY}-sess-a`)).toBe(true)
  await seen.clock.advance(5 * 60_000)
  expect(wrapUps(seen)).toHaveLength(1)
})

test('a pause another session wrote for a later reset is kept, and this session wraps up once', async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  const WEEKLY = '2026-10-03T19:00:00.000Z'
  const other: Pause = {
    status: 'active',
    kinds: ['seven_day'],
    percentUsed: 97,
    resetsAt: WEEKLY,
    wakeAt: Date.parse(WEEKLY) + 120_000,
    triggeredBy: 'sess-b',
  }
  seen.duringClaim = name => {
    if (name.startsWith('pause-')) seen.files.set(PAUSE_FILE, JSON.stringify(other))
  }
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  expect(pauseOf(seen)).toEqual(other)
  await seen.clock.advance(5 * 60_000)
  expect(wrapUps(seen)).toHaveLength(1)
})

test(
  'a session opened during a pause only waits; at the reset it is told, not set to work',
  LONG,
  async ($, on) => {
  const seen = world(on)
  const pause: Pause = {
    status: 'active',
    kinds: ['five_hour'],
    percentUsed: 98,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  await start($)

  expect(wrapUps(seen)).toEqual([])
  expect(cardOf(seen)?.text).toContain('Work resumes on its own at Fri 2026-10-02 12:02')
  await seen.clock.advance(WAKE - NOW)
  // Another session carries the saved work; this one only learns the limits reset.
  expect(resumes(seen)).toEqual([])
  expect(cardOf(seen)?.id).toBe(`reset:${RESET}`)
})

test('a session opened after the reset is told to resume by hand', async ($, on) => {
  const seen = world(on)
  const pause: Pause = {
    status: 'active',
    kinds: ['five_hour'],
    percentUsed: 98,
    resetsAt: RESET,
    wakeAt: NOW - 1,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  await start($)

  expect(cardOf(seen)?.text).toContain('Run /start-session (or /session-start) to resume')
  expect(pauseOf(seen)?.status).toBe('done')
  expect(resumes(seen)).toEqual([])
})

test('disarm-global stops the automatic resume and ends the pause', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 99, resetsAt: RESET }]
  await endTurn($)
  const answer = await $.command.run({ command: 'usage-guard', args: 'disarm-global' } as never)

  expect(answer.text).toContain('Disarmed every session')
  expect(pauseOf(seen)?.status).toBe('cancelled')
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

// A new 5-hour window, opened half an hour from now: it resets 3.5 hours after the paused one.
const NEW_WINDOW = new Date(NOW + 30 * 60_000 + 5 * 3_600_000).toISOString()
const HOUR = 3_600_000
const afterReset = (ms: number) => new Date(Date.parse(RESET) + ms).toISOString()
const FIVE_HOUR_PAUSE: Pause = {
  status: 'active',
  kinds: ['five_hour'],
  percentUsed: 96,
  resetsAt: RESET,
  wakeAt: WAKE,
  triggeredBy: 'sess-b',
}
const fresh = (percentUsed: number, resetsAt?: string): SessionRateLimit => ({
  kind: 'five_hour',
  percentUsed,
  resetsAt,
})
const BOTH: Partial<Pause> = {
  kinds: ['five_hour', 'seven_day'],
  resetsAt: afterReset(48 * HOUR),
  resets: { five_hour: RESET, seven_day: afterReset(48 * HOUR) },
}
const EARLY_RESETS: [string, Partial<Pause>, SessionRateLimit[], number, boolean][] = [
  ['a new window an hour after the paused reset ends it', {}, [fresh(2, afterReset(HOUR))], NOW, true],
  ['a minute short of an hour is the same window', {}, [fresh(2, afterReset(HOUR - 60_000))], NOW, false],
  ['a reading at the line holds', {}, [fresh(95, afterReset(HOUR))], NOW, false],
  ['a reading just under the line ends it', {}, [fresh(94.9, afterReset(HOUR))], NOW, true],
  ['a reading with no reset holds', {}, [fresh(2)], NOW, false],
  ['a paused kind missing from the reading holds', {}, [], NOW, false],
  ['a cancelled pause ends', { status: 'cancelled' }, [fresh(2, afterReset(HOUR))], NOW, true],
  ['a finished pause is not ended again', { status: 'done' }, [fresh(2, afterReset(HOUR))], NOW, false],
  ['a pause past its wake has nothing to end', {}, [fresh(2, afterReset(HOUR))], WAKE, false],
  [
    'every paused kind must read clear',
    BOTH,
    [fresh(2, afterReset(HOUR)), { kind: 'seven_day', percentUsed: 97, resetsAt: afterReset(48 * HOUR) }],
    NOW,
    false,
  ],
  [
    'each kind is measured against its own paused reset',
    BOTH,
    [fresh(2, afterReset(HOUR)), { kind: 'seven_day', percentUsed: 3, resetsAt: afterReset(49 * HOUR) }],
    NOW,
    true,
  ],
]
for (const [name, change, limits, now, isEnded] of EARLY_RESETS) {
  test(`early reset: ${name}`, () => {
    expect(isResetEarly({ ...FIVE_HOUR_PAUSE, ...change }, limits, 95, now)).toBe(isEnded)
  })
}

// This session joins a pause another session wrote, and wraps up with work under it.
async function joinWithWork($: Engine, seen: World): Promise<void> {
  seen.files.set(PAUSE_FILE, JSON.stringify(FIVE_HOUR_PAUSE))
  await doWork($)
  await seen.clock.advance(60_000)
  await endTurn($)
}

async function advanceToWake(seen: World): Promise<void> {
  for (let left = WAKE - (await seen.clock.now()); left > 0; left -= 10 * 60_000)
    await seen.clock.advance(Math.min(10 * 60_000, left))
}

test('an early reset resumes an active pause at once, and its old wake does not again', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [fresh(96, RESET)]
  await endTurn($)
  seen.limits = [fresh(2, NEW_WINDOW)]
  await seen.clock.advance(60_000)

  expect(pauseOf(seen)?.status).toBe('done')
  expect(resumes(seen)).toHaveLength(1)
  await advanceToWake(seen)
  expect(resumes(seen)).toHaveLength(1)
})

test('an early reset resumes a session whose arm recorded work, with no work claim', LONG, async ($, on) => {
  const seen = world(on)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: true,
    session: 'sess-a', workedIn: ['sess-a'] }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-a' }))
  seen.files.set(`${CLAIMS_DIR}/${KEY}-sess-a/arm.json`, JSON.stringify(arm))
  seen.claims.add(`${KEY}-sess-a`)
  await start($)
  seen.limits = [fresh(2, NEW_WINDOW)]
  await seen.clock.advance(60_000)

  expect(resumes(seen)).toHaveLength(1)
})

test('a session whose wake another session brought forward resumes at its next check', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await joinWithWork($, seen)
  // The other session saw the new window first and resumed itself.
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...FIVE_HOUR_PAUSE, status: 'done', wakeAt: NOW + 60_000 }))
  await seen.clock.advance(2 * 60_000)

  expect(resumes(seen)).toHaveLength(1)
  await advanceToWake(seen)
  expect(resumes(seen)).toHaveLength(1)
})

test('an early reset of a pause cancelled elsewhere ends its hold and resumes nothing', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await joinWithWork($, seen)
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...FIVE_HOUR_PAUSE, status: 'cancelled' }))
  seen.limits = [fresh(2, NEW_WINDOW)]
  await seen.clock.advance(60_000)

  expect(pauseOf(seen)?.status).toBe('cancelled')
  expect(pauseOf(seen)?.wakeAt).toBeLessThan(WAKE)
  await advanceToWake(seen)
  expect(resumes(seen)).toEqual([])
})

test('a pause over two limits ends early once both read in new windows', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [fresh(96, RESET), { kind: 'seven_day', percentUsed: 97, resetsAt: afterReset(48 * HOUR) }]
  await endTurn($)
  seen.limits = [fresh(2, NEW_WINDOW), { kind: 'seven_day', percentUsed: 3, resetsAt: afterReset(7 * 24 * HOUR) }]
  await seen.clock.advance(60_000)

  expect(pauseOf(seen)?.status).toBe('done')
  expect(resumes(seen)).toHaveLength(1)
})

test('an arm not yet due keeps its own time when the pause ends early', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [fresh(40, new Date(NOW + HOUR).toISOString()), { kind: 'seven_day', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h "check CI"' } as never)
  seen.limits = [fresh(2, NEW_WINDOW), { kind: 'seven_day', percentUsed: 3, resetsAt: afterReset(7 * 24 * HOUR) }]
  await seen.clock.advance(60_000)

  expect(resumes(seen)).toHaveLength(1)
  expect(resumes(seen)[0]).not.toContain('check CI')
  // The arm fires at the 5-hour reset it was set for, with its reason.
  for (let step = 0; step < 7; step++) await seen.clock.advance(10 * 60_000)
  expect(resumes(seen)).toHaveLength(2)
  expect(resumes(seen)[1]).toContain('check CI')
})

// A weekly pause whose reset is two days out, ended early by a banked reset: the weekly reads 3% in a new window.
async function endWeeklyEarly($: Engine, seen: World): Promise<void> {
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'seven_day', percentUsed: 97, resetsAt: afterReset(48 * HOUR) }]
  await endTurn($)
  seen.limits = [{ kind: 'seven_day', percentUsed: 3, resetsAt: afterReset(7 * 24 * HOUR) }]
  await seen.clock.advance(60_000)
}

test('after an early end, a 5-hour limit hit before the old weekly reset pauses again', LONG, async ($, on) => {
  const seen = world(on)
  await endWeeklyEarly($, seen)
  expect(pauseOf(seen)?.status).toBe('done')
  await doWork($)
  seen.limits = [fresh(96, new Date(NOW + 3 * HOUR).toISOString()), { ...seen.limits[0]!, percentUsed: 4 }]
  await endTurn($)

  expect(pauseOf(seen)?.status).toBe('active')
  expect(pauseOf(seen)?.kinds).toEqual(['five_hour'])
})

test('after an early end, an older reading of the paused window does not pause again', LONG, async ($, on) => {
  const seen = world(on)
  await endWeeklyEarly($, seen)
  await doWork($)
  seen.limits = [{ kind: 'seven_day', percentUsed: 97, resetsAt: afterReset(48 * HOUR) }]
  await endTurn($)

  expect(pauseOf(seen)?.status).toBe('done')
})

const BRING_FORWARD: [string, Pause | undefined, boolean][] = [
  ['an unchanged file is brought forward', FIVE_HOUR_PAUSE, true],
  ['a cancel written since the read wins', { ...FIVE_HOUR_PAUSE, status: 'cancelled' }, false],
  ['an extension written since the read wins', { ...FIVE_HOUR_PAUSE, resetsAt: afterReset(48 * HOUR) }, false],
  ['a file gone since the read writes nothing', undefined, false],
]
for (const [name, current, isWritten] of BRING_FORWARD) {
  test(`bring forward: ${name}`, () => {
    const forward = bringForward(FIVE_HOUR_PAUSE, current, NOW)
    expect(forward).toEqual(isWritten ? { ...FIVE_HOUR_PAUSE, wakeAt: NOW, isBroughtForward: true } : undefined)
  })
}

test('after an early end, a stale weekly reading beside a hot 5-hour one pauses for 5h only', LONG, async ($, on) => {
  const seen = world(on)
  await endWeeklyEarly($, seen)
  await doWork($)
  seen.limits = [
    fresh(96, new Date(NOW + 3 * HOUR).toISOString()),
    { kind: 'seven_day', percentUsed: 97, resetsAt: afterReset(48 * HOUR) },
  ]
  await endTurn($)

  expect(pauseOf(seen)?.kinds).toEqual(['five_hour'])
})

test('after an early end, a stale weekly reading stays dropped after a later pause', LONG, async ($, on) => {
  const seen = world(on)
  await endWeeklyEarly($, seen)
  const later: Pause = { ...FIVE_HOUR_PAUSE, status: 'done', resetsAt: new Date(NOW + 30 * 60_000).toISOString() }
  seen.files.set(PAUSE_FILE, JSON.stringify(later))
  await doWork($)
  seen.limits = [{ kind: 'seven_day', percentUsed: 97, resetsAt: afterReset(48 * HOUR) }]
  await endTurn($)

  expect(pauseOf(seen)).toEqual(later)
})

const FENCE: Fence = { seven_day: afterReset(48 * HOUR) }
const weekly = (hours: number): SessionRateLimit => ({
  kind: 'seven_day',
  percentUsed: 97,
  resetsAt: afterReset(hours * HOUR),
})
const FENCED: [string, SessionRateLimit, boolean][] = [
  ['a reading of the fenced window is stale', weekly(48), false],
  ['a reading of an older window is stale', weekly(47), false],
  ['a reading of a later window is fresh', weekly(49), true],
  ['a limit with no fence is fresh', { kind: 'five_hour', percentUsed: 97, resetsAt: RESET }, true],
]
for (const [name, limit, isFresh] of FENCED) {
  test(`fence: ${name}`, () => {
    expect(unfenced([limit], FENCE)).toEqual(isFresh ? [limit] : [])
  })
}

// A weekly pause that ended early, made on the account named (none: no login on record).
const weeklyEnd = (hours: number, account?: string): Pause => ({
  ...FIVE_HOUR_PAUSE,
  kinds: ['seven_day'],
  resetsAt: afterReset(hours * HOUR),
  resets: { seven_day: afterReset(hours * HOUR) },
  ...(account ? { account } : {}),
})
const fenceOf = (start: Fence, ends: Pause[]): Fence => ends.reduce(fenceAfter, start)
// An older module fences at the top level alone, after A's early end.
const OLDER_AFTER_A: Fence = { ...fenceOf({}, [weeklyEnd(48, 'a')]), seven_day: afterReset(50 * HOUR) }
// Fence, early ends, the reading's weekly reset in hours, the login on record, and whether the reading is fresh.
const BY_ACCOUNT: [string, Fence, Pause[], number, string | undefined, boolean][] = [
  ["on A, a reading of A's fenced window is stale", {}, [weeklyEnd(48, 'a')], 48, 'a', false],
  ['on A, a reading of an older window is stale', {}, [weeklyEnd(48, 'a')], 47, 'a', false],
  ["on B, a stale reading of A's exact window is dropped", {}, [weeklyEnd(48, 'a')], 48, 'b', false],
  ["on B, B's own window that resets earlier is fresh", {}, [weeklyEnd(48, 'a')], 47, 'b', true],
  ['with no login on record, an older window is stale', {}, [weeklyEnd(48, 'a')], 47, undefined, false],
  ['on B, both of A\'s early ends stay fenced', {}, [weeklyEnd(47, 'a'), weeklyEnd(48, 'a')], 47, 'b', false],
  ['on B, a fence with no account keeps older windows stale after A\'s later one', {},
    [weeklyEnd(47), weeklyEnd(48, 'a')], 46, 'b', false],
  ['on B, a fence with no account after A\'s later one keeps older windows stale', {},
    [weeklyEnd(48, 'a'), weeklyEnd(47)], 46, 'b', false],
  ["on B, an older module's fence keeps older windows stale after A's later one", { seven_day: afterReset(47 * HOUR) },
    [weeklyEnd(48, 'a')], 46, 'b', false],
  ["on B, an older module's fence written after A's keeps older windows stale", OLDER_AFTER_A, [], 49, 'b', false],
]
for (const [name, start, ends, hours, account, isFresh] of BY_ACCOUNT) {
  test(`fence per account: ${name}`, () => {
    expect(unfenced([weekly(hours)], fenceOf(start, ends), account)).toEqual(isFresh ? [weekly(hours)] : [])
  })
}

test("fence: a pause an older module ended early keeps its window stale on its account", () => {
  // A's fence is later, so the older module's early end on B left the file as it was.
  const file = fenceOf({}, [weeklyEnd(48, 'a')])
  const endedOnB: Pause = { ...weeklyEnd(47, 'b'), isBroughtForward: true }
  const switched: Pause = { ...endedOnB, isAccountLift: true }
  expect(unfenced([weekly(47)], fenceWith(file, endedOnB), 'b')).toEqual([])
  expect(unfenced([weekly(47)], fenceWith(file, switched), 'b')).toEqual([weekly(47)])
})

test('fence: the top level keeps the latest reset of each paused kind, the one older modules read', () => {
  const pause: Pause = { ...FIVE_HOUR_PAUSE, ...BOTH, account: 'b' }
  const fence = fenceAfter({ five_hour: afterReset(HOUR) }, pause)
  expect([fence.five_hour, fence.seven_day]).toEqual([afterReset(HOUR), afterReset(48 * HOUR)])
})

test('an arm moved onto the pause is used once by the early resume and never fires again', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [fresh(40, new Date(NOW + HOUR).toISOString()), { kind: 'seven_day', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h "check CI"' } as never)
  // The arm comes due during the pause and moves onto its wake.
  for (let step = 0; step < 7; step++) await seen.clock.advance(10 * 60_000)
  expect(resumes(seen)).toEqual([])
  seen.limits = [fresh(2, NEW_WINDOW), { kind: 'seven_day', percentUsed: 3, resetsAt: afterReset(7 * 24 * HOUR) }]
  await seen.clock.advance(60_000)
  expect(resumes(seen)).toHaveLength(1)
  expect(resumes(seen)[0]).toContain('check CI')

  // A later pause replaces the file before the old wake comes.
  const later: Pause = { ...FIVE_HOUR_PAUSE, status: 'done', resetsAt: NEW_WINDOW, wakeAt: NOW + 3 * HOUR }
  seen.files.set(PAUSE_FILE, JSON.stringify(later))
  await advanceToWake(seen)
  await seen.clock.advance(10 * 60_000)
  expect(resumes(seen)).toHaveLength(1)
})

test('a lower reading of the same window keeps the pause', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  seen.limits = [fresh(99, RESET)]
  await endTurn($)
  await $.command.run({ command: 'usage-guard', args: 'cancel' } as never)
  seen.limits = [fresh(70, RESET)]
  await seen.clock.advance(60_000)

  expect(pauseOf(seen)?.status).toBe('cancelled')
  expect(pauseOf(seen)?.wakeAt).toBe(WAKE)
})

test(
  'a session that changed nothing only waits near the limit, and is not set to work after',
  LONG,
  async ($, on) => {
  const seen = world(on)
  await start($)
  // Reading counts as no work.
  await $.tool.call({ tool: 'Read', file_path: 'C:/Repos/my-game/a.txt' } as never)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)

  expect(pauseOf(seen)?.status).toBe('active')
  expect(wrapUps(seen)).toEqual([])
  expect(cardOf(seen)?.id).toBe(`paused:${RESET}`)
  await seen.clock.advance(WAKE - NOW)
  // Another session carries the saved work; this one only learns the limits reset.
  expect(resumes(seen)).toEqual([])
  expect(cardOf(seen)?.id).toBe(`reset:${RESET}`)
})

// The card draws through the engine's own validation on each surface the CLI and the Desktop app use.
for (const surface of ['terminal', 'desktop'] as const) {
  test(`the pause shows a card that stays until dismissed, for every session, on ${surface}`, async ($, on) => {
    const seen = world(on)
    await start($)
    seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
    await endTurn($)

    expect(cardOf(seen)?.id).toBe(`paused:${RESET}`)
    expect(cardOf(seen)?.text).toContain('Work resumes on its own at Fri 2026-10-02 12:02')
    await seen.clock.advance(30_000)
    const ui = await mountCard($, surface)
    expect(await ui.find({ key: 'usage-dismiss' })).toBeDefined()
    expect(await ui.find({ key: 'usage-cancel' })).toBeDefined()

    await ui.press({ key: 'usage-dismiss' })
    expect(cardOf(seen)?.dismissed).toBe(true)
    // Another session reaching the same event does not raise the dismissed card again.
    seen.sessionId = 'sess-b'
    await seen.clock.advance(60_000)
    expect(seen.claims.has(`${KEY}-sess-b`)).toBe(true)
    expect(cardOf(seen)?.dismissed).toBe(true)
  })
}

test('the card cancels the automatic resume', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  const ui = await mountCard($)
  await ui.press({ key: 'usage-cancel' })

  expect(pauseOf(seen)?.status).toBe('cancelled')
  expect(cardOf(seen)?.id).toBe(`cancelled:${RESET}`)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('the resume replaces the pause card', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.advance(WAKE - NOW)

  expect(cardOf(seen)).toEqual({
    id: `reset:${RESET}`,
    text: 'Plan limits have reset. Sessions are resuming their saved work.',
    dismissed: false,
  })
})

test('a session whose entry in the shared pause was overwritten does not wrap up twice', async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  // Another session wrote the shared pause at the same moment, from an older read.
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pauseOf(seen), triggeredBy: 'sess-b', handled: ['sess-b'] }))
  await seen.clock.advance(60_000)
  await endTurn($)

  expect(wrapUps(seen)).toHaveLength(1)
})

test('a session that loses the pause claim still stops its own project once', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  // The other session, in another project, won the pause claim and has not written the file yet.
  seen.claims.add(`pause-${KEY}`)
  seen.claims.add(`stop-${KEY}-c__repos_other-project`)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()

  expect(seen.claims.has(`stop-${KEY}-c__repos_my-game`)).toBe(true)
  expect(wrapUps(seen)).toHaveLength(1)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test('a session that loses the pause claim honours a cancel written since the winner paused', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  // The other session won the claim and wrote its pause; the person cancelled it before this check.
  seen.claims.add(`pause-${KEY}`)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  // Its pause lands, already cancelled, while this session makes its claim.
  seen.duringClaim = name => {
    if (name !== `pause-${KEY}`) return
    const cancelled = {
      status: 'cancelled',
      kinds: ['five_hour'],
      percentUsed: 96,
      resetsAt: RESET,
      wakeAt: WAKE,
      triggeredBy: 'sess-b',
    }
    seen.files.set(PAUSE_FILE, JSON.stringify(cancelled))
  }
  await endTurn($)

  expect(pauseOf(seen)?.status).toBe('cancelled')
  expect(wrapUps(seen)).toEqual([])
  expect(seen.claims.has(`${KEY}-sess-a`)).toBe(false)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('a cancel of an extended pause holds against a session still reading the earlier reset', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()
  expect(wrapUps(seen)).toHaveLength(1)
  // Another session extended the pause to the weekly reset, then the person cancelled it.
  const WEEKLY = '2026-10-03T19:00:00.000Z'
  const wakeAt = Date.parse(WEEKLY) + 120_000
  const extended = { ...pauseOf(seen), resetsAt: WEEKLY, wakeAt, episode: RESET }
  seen.files.set(PAUSE_FILE, JSON.stringify(extended))
  await $.command.run({ command: 'usage-guard', args: 'cancel' } as never)
  // This idle session's reading still names the 5-hour reset.
  await seen.clock.advance(WAKE - NOW + 60_000)

  expect(pauseOf(seen)?.status).toBe('cancelled')
  expect(pauseOf(seen)?.resetsAt).toBe(WEEKLY)
  expect(resumes(seen)).toEqual([])
})

test('after a hot reload during a pause, the first turn arms the wake timer again', LONG, async ($, on) => {
  const seen = world(on)
  // This session wrapped up before the reload; the reload dropped its timer and skipped session.start.
  const pause = {
    status: 'active',
    kinds: ['five_hour'],
    percentUsed: 98,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-a',
    handled: ['sess-a'],
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  seen.claims.add(`${KEY}-sess-a`)
  // It wrapped up with work: the claim says so, though the reload emptied the module's memory.
  seen.claims.add(`work-${KEY}-sess-a`)
  await $.turn.start({ turnId: 't2' } as never)

  expect(wrapUps(seen)).toEqual([])
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test('work whose claim failed before a hot reload is never called no work at the reset', async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  // The wrap-up's own work claim fails: it counts as a win in memory and leaves nothing on disk.
  seen.failClaims = new Set([`work-${KEY}-sess-a`])
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.settle()
  expect(wrapUps(seen)).toHaveLength(1)
  expect(seen.claims.has(`work-${KEY}-sess-a`)).toBe(false)
})

test('after a hot reload, a session with no work on record waits and says what is on record', LONG, async ($, on) => {
  const seen = world(on)
  // The state the test above leaves, after a hot reload emptied the module's memory: the session
  // wrapped up, but its work claim never reached the disk.
  const pause = { status: 'active', kinds: ['five_hour'], percentUsed: 98, resetsAt: RESET, wakeAt: WAKE }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pause, triggeredBy: 'sess-a' }))
  seen.claims.add(`${KEY}-sess-a`)
  await $.turn.start({ turnId: 't2' } as never)
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toEqual([])
  // It asked for its work claim and found none on record (it won it now), so it took the notice path.
  expect(seen.claims.has(`work-${KEY}-sess-a`)).toBe(true)
  // The test engine keeps no transcript, so the notice is checked as text: what is on record, never
  // a claim that the session saved nothing.
  expect(NO_WORK_REST).toContain('No saved work is on record for this session')
  expect(NO_WORK_REST).not.toContain('saved no work')
})

test(
  'a failed resume claim resumes nothing and leaves no work claim for another instance to find',
  LONG,
  async ($, on) => {
  const seen = world(on)
  const pause = { status: 'active', kinds: ['five_hour'], percentUsed: 98, resetsAt: RESET, wakeAt: WAKE }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pause, triggeredBy: 'sess-a' }))
  seen.claims.add(`${KEY}-sess-a`)
  seen.failClaims = new Set([`resume-${KEY}-sess-a`])
  await $.turn.start({ turnId: 't2' } as never)
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toEqual([])
  // Had it asked, an instance a hot reload left beside it would win the resume claim for real, find
  // this work claim taken and resume a session that saved nothing.
  expect(seen.claims.has(`work-${KEY}-sess-a`)).toBe(false)
  expect(pauseOf(seen)?.status).toBe('done')
})

test(
  'a failed arm claim resumes nothing, so a second instance cannot resume the session twice',
  LONG,
  async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  seen.failClaims = new Set([`arm-${KEY}-sess-a`])
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toEqual([])
  expect(seen.claims.has(`arm-${KEY}-sess-a`)).toBe(false)
})

test('a session resumes once per reset, even beside an instance left by a hot reload', LONG, async ($, on) => {
  const seen = world(on)
  const pause = {
    status: 'done',
    kinds: ['five_hour'],
    percentUsed: 98,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-a',
    handled: ['sess-a'],
  }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pause, status: 'active' }))
  seen.claims.add(`${KEY}-sess-a`)
  await $.turn.start({ turnId: 't2' } as never)
  // The instance from before the reload woke first: it claimed this session's resume and marked the pause done.
  seen.claims.add(`resume-${KEY}-sess-a`)
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toEqual([])
})

test('stop commands are found by the project folder name, case-insensitively, and only for that project', () => {
  const table = { 'My-Game': [['docker', 'compose', 'stop']] }
  expect(stopCommandsFor('C:\\Repos\\my-game', table)).toEqual([['docker', 'compose', 'stop']])
  expect(stopCommandsFor('/home/me/repos/MY-GAME/', table)).toEqual([['docker', 'compose', 'stop']])
  expect(stopCommandsFor('C:/Repos/app', table)).toEqual([])
})

test('crossing the line mid-turn waits for the turn to end before the wrap-up runs', async ($, on) => {
  const seen = world(on)
  await start($)
  await $.turn.start({ turnId: 't1' } as never)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  // The 60-second check fires while the turn is still running.
  await seen.clock.advance(60_000)

  expect(pauseOf(seen)?.status).toBe('active')
  expect(cardOf(seen)?.id).toBe(`paused:${RESET}`)
  expect(wrapUps(seen)).toEqual([])

  await endTurn($)
  expect(wrapUps(seen)).toHaveLength(1)
  // Once only: later checks find the wrap-up done.
  await seen.clock.advance(60_000)
  await endTurn($)
  expect(wrapUps(seen)).toHaveLength(1)
})

// Since Claude Code 2.1.299 a subagent's turn fires turn.start too, with no main turn.complete after it.
test("a subagent's turn between main's turns does not hold the wrap-up", async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  await endTurn($)
  await $.turn.start({ turnId: 's1', agentId: 'a1' } as never)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await seen.clock.advance(60_000)

  expect(wrapUps(seen)).toHaveLength(1)
})

test("a subagent's turn ending mid-turn does not start the wrap-up beside main's turn", async ($, on) => {
  const seen = world(on)
  await start($)
  await $.turn.start({ turnId: 't1' } as never)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await seen.clock.advance(60_000)
  await $.turn.start({ turnId: 's1', agentId: 'a1' } as never)
  await $.turn.complete({
    turnId: 's1',
    agentId: 'a1',
    answer: '',
    durationMs: 1,
    isAborted: false,
    reason: 'answer',
  } as never)
  expect(wrapUps(seen)).toEqual([])

  await endTurn($)
  expect(wrapUps(seen)).toHaveLength(1)
})

test('a wrap-up owed by a running turn still runs when another session extends the pause', async ($, on) => {
  const seen = world(on)
  await start($)
  await $.turn.start({ turnId: 't1' } as never)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await seen.clock.advance(60_000)
  // Before the turn ends, another session crosses the weekly line and extends the pause in place.
  const WEEKLY = '2026-10-03T19:00:00.000Z'
  const wakeAt = Date.parse(WEEKLY) + 120_000
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pauseOf(seen), resetsAt: WEEKLY, wakeAt, episode: RESET }))
  await endTurn($)

  expect(wrapUps(seen)).toHaveLength(1)
  await seen.clock.advance(60_000)
  expect(wrapUps(seen)).toHaveLength(1)
})

test('a wrap-up owed by a running turn is dropped when the pause is cancelled before it ends', async ($, on) => {
  const seen = world(on)
  await start($)
  await $.turn.start({ turnId: 't1' } as never)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await seen.clock.advance(60_000)
  await $.command.run({ command: 'usage-guard', args: 'cancel' } as never)
  await endTurn($)

  expect(wrapUps(seen)).toEqual([])
})

test('an armed session resumes after the reset it named, below the line and without a pause', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  const answer = await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  expect(answer).toEqual(expect.objectContaining({ text: expect.stringContaining('Armed') }))

  await seen.clock.advance(WAKE - NOW - 1)
  expect(resumes(seen)).toEqual([])
  await seen.clock.advance(1)
  expect(resumes(seen)).toHaveLength(1)
  // Nothing is shared: no pause, no wrap-up, no card for the other sessions.
  expect(pauseOf(seen)).toBeUndefined()
  expect(wrapUps(seen)).toEqual([])
})

test('disarm drops the armed wake', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  const answer = await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  expect(answer).toEqual(expect.objectContaining({ text: expect.stringContaining('Disarmed') }))
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('an arm for the reset a pause already resumes at does not resume the session twice', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  expect(pauseOf(seen)?.status).toBe('active')

  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test('arming names a known reset, or says why it cannot', () => {
  const limits: SessionRateLimit[] = [
    { kind: 'five_hour', percentUsed: 40, resetsAt: RESET },
    { kind: 'seven_day', percentUsed: 10 },
  ]
  expect(planArm(limits, '5h', 2, NOW)).toEqual({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE })
  expect(planArm(limits, 'week', 2, NOW)).toBe('No weekly reset is known yet, so there is nothing to arm.')
  const usage = 'Name the reset to wake at: /usage-guard arm 5h or /usage-guard arm week.'
  expect(planArm(limits, '', 2, NOW)).toBe(usage)
  expect(planArm(limits, 'day', 2, NOW)).toBe(usage)
  // A reading that still names a reset already past is no reset to wait for.
  const past = Date.parse(RESET)
  expect(planArm(limits, '5h', 2, past)).toBe('No 5-hour reset is known yet, so there is nothing to arm.')
  expect(planArm(limits, '5h', 2, past - 1)).toEqual({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE })
  // A reset time that does not read as a date is no reset either.
  const unreadable: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 40, resetsAt: 'soon' }]
  expect(planArm(unreadable, '5h', 2, NOW)).toBe('No 5-hour reset is known yet, so there is nothing to arm.')
})

test('an arm resumes the session once when a pause for its reset began after the last check', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  await seen.clock.advance(WAKE - NOW - 30_000)
  // Another session paused for the same reset after this session's last check.
  const pause: Pause = {
    status: 'active',
    kinds: ['five_hour'],
    percentUsed: 97,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  await seen.clock.advance(30_000)
  expect(resumes(seen)).toHaveLength(1)
  expect(pauseOf(seen)?.status).toBe('done')
})

test('an armed wake that comes due during a pause leaves the resume to the pause', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  // Another session paused for the weekly reset, which falls three hours after the armed one.
  const weekly = '2026-10-02T22:00:00.000Z'
  const weeklyWake = Date.parse(weekly) + 2 * 60_000
  const pause: Pause = {
    status: 'active',
    kinds: ['seven_day'],
    percentUsed: 99,
    resetsAt: weekly,
    wakeAt: weeklyWake,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))

  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
  await seen.clock.advance(weeklyWake - WAKE)
  expect(resumes(seen)).toHaveLength(1)
})

test('an armed wake another instance of this module already fired does not resume again', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  // The instance a hot reload left behind won the claim first.
  seen.claims.add(`arm-${KEY}-sess-a`)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('the earlier cancel command still disarms every session, this one included', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  await $.command.run({ command: 'usage-guard', args: 'cancel' } as never)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test("a pause cancelled elsewhere without a disarm leaves this session's own arm in place", LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  // Session B paused for the same reset and its pause was cancelled; nobody disarmed every session.
  const cancelled: Pause = {
    status: 'cancelled',
    kinds: ['five_hour'],
    percentUsed: 97,
    resetsAt: RESET,
    wakeAt: WAKE,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(cancelled))
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test(
  'an arm that met a longer pause still resumes the session after another session cancels it',
  LONG,
  async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  const later = '2026-10-02T22:00:00.000Z'
  const laterWake = Date.parse(later) + 2 * 60_000
  const pause: Pause = {
    status: 'active',
    kinds: ['seven_day'],
    percentUsed: 99,
    resetsAt: later,
    wakeAt: laterWake,
    triggeredBy: 'sess-b',
  }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
  // The status still names the arm, now at the pause's wake.
  const status = await $.command.run({ command: 'usage-guard', args: '' } as never)
  expect(status).toEqual(expect.objectContaining({ text: expect.stringContaining('Armed to resume') }))
  // Session B cancels the pause: no pause resume comes, and the arm resumes this session once.
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pause, status: 'cancelled' }))
  await seen.clock.advance(laterWake - WAKE)
  expect(resumes(seen)).toHaveLength(1)
})

test('/usage-guard shows its arguments in the menu and lists them on help', async ($, on) => {
  world(on)
  await start($)
  const hint = registered.find(command => command.name === 'usage-guard')?.argumentHint
  const arm = 'arm 5h|week|HH:MM [compact] ["reason"]'
  expect(hint).toBe(`[help | settings | set | phone | ${arm} | disarm | disarm-global | lift | lift-all | adopt]`)
  const help = await $.command.run({ command: 'usage-guard', args: 'help' } as never)
  const lines = [
    '/usage-guard disarm-global',
    '/usage-guard arm 5h|week',
    '/usage-guard arm HH:MM',
    '/usage-guard arm ... compact',
    '/usage-guard arm ... "reason"',
    '/usage-guard disarm',
    '/usage-guard settings',
    '/usage-guard phone',
    '/usage-guard adopt [keep | drop]',
  ]
  for (const line of lines)
    expect(help).toEqual(expect.objectContaining({ text: expect.stringContaining(line) }))
})

test('after a /clear the new session id has no work: it only waits, and is not set to work', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  // A /clear: the process goes on under a new session id, with no session.start.
  seen.sessionId = 'sess-b'
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  expect(wrapUps(seen)).toEqual([])
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})
