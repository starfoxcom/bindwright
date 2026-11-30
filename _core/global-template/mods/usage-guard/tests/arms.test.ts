import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import { catchUpOf, parseSavedArm } from '../hooks/arms'
import { CACHE_LIFE_MS, measured, outcomeOf, outcomeText, shouldCompactAtPause } from '../hooks/compact'
import { countOpenTasks, EMPTY_ARM_NOTE } from '../hooks/plan'
import type { World } from './world'
import {
  ARM_FILE,
  cardOf,
  doWork,
  endTurn,
  KEY,
  moment,
  mountCard,
  NOW,
  PAUSE_FILE,
  pauseOf,
  quietWakes,
  RESET,
  resumes,
  start,
  TASKS_DIR,
  WAKE,
  world,
  wrapUps,
} from './world'

// Compaction at a pause and on an armed resume, arms with nothing pending, saved arms, and the phone view.

// For tests that run the fake clock to a wake or keep a card mounted through it: past the 5 s default on
// a slower machine.
const LONG = { timeoutMs: 15_000 }

// The colour the slim line was drawn in, or undefined when it was not drawn.
const lineColor = (found: unknown) => (found as { props?: { color?: string } } | undefined)?.props?.color

// A working session crosses the line at a turn's end, so the wrap-up note runs as the next turn.
async function crossAndWrapUp($: Engine, seen: World, resetsAt = RESET): Promise<void> {
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt }]
  await endTurn($)
  await seen.clock.settle()
  expect(wrapUps(seen)).toHaveLength(1)
}

test('a session that resumes by itself compacts once its wrap-up turn ends, and says what it freed', async ($, on) => {
  const seen = world(on)
  seen.context = { ...seen.context, tokens: 400_000 }
  await crossAndWrapUp($, seen)
  // Not beside the turn that crossed the line: only after the wrap-up's own turn.
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(1)
  expect(seen.compactions[0]).toContain('resumes its saved work on its own')
  expect(seen.statuses.at(-1)).toMatch(/· compacted$/)
  // The engine's own 30k leaves out what every request carries: the next reply's size is the real one.
  seen.context = { ...seen.context, tokens: 125_000 }
  // Once: later turns during the pause compact nothing more.
  await endTurn($)
  expect(seen.statuses.at(-1)).toContain('compacted to 125k')
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(1)
})

test("a compaction owed by the wrap-up waits out another plugin's turn and runs after it", async ($, on) => {
  const seen = world(on)
  seen.context = { ...seen.context, tokens: 400_000 }
  await crossAndWrapUp($, seen)
  await endTurn($)
  // Another plugin's prompt starts a turn before the owed compaction comes due.
  await $.turn.start({ turnId: 't2', prompt: 'a plugin prompt' } as never)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
  await endTurn($)
  await seen.clock.advance(1_000)

  expect(seen.compactions).toHaveLength(1)
  expect(seen.statuses.at(-1)).toMatch(/· compacted$/)
})

test('a fill just under the compaction setting is not rounded up past it', async ($, on) => {
  const seen = world(on)
  // 34.8% of a 500k compaction window, under the default 35%.
  seen.context = { ...seen.context, tokens: 174_000, breakdown: { rawMaxTokens: 500_000 } as never }
  await crossAndWrapUp($, seen)
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
})

test('after a reload in a pause, a wrap-up begun at a turn end compacts after its own turn', async ($, on) => {
  const seen = world(on)
  seen.context = { ...seen.context, tokens: 400_000 }
  const pause = { status: 'active', kinds: ['five_hour'], percentUsed: 97, resetsAt: RESET, wakeAt: WAKE }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pause, triggeredBy: 'sess-b' }))
  // No session.start: the module reloaded mid-turn, and the turn changed something after it.
  await doWork($)
  await endTurn($)
  expect(wrapUps(seen)).toHaveLength(1)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(1)
})

test('a pause compacts nothing when the context is below the setting', async ($, on) => {
  const seen = world(on)
  await crossAndWrapUp($, seen)
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
})

test('a pause compacts nothing when the wake comes before the cache would go cold', async ($, on) => {
  const seen = world(on)
  seen.context = { ...seen.context, tokens: 400_000 }
  await crossAndWrapUp($, seen, new Date(NOW + 30 * 60_000).toISOString())
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
})

test('a session with nothing saved compacts nothing at the pause', async ($, on) => {
  const seen = world(on)
  seen.context = { ...seen.context, tokens: 400_000 }
  await start($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 96, resetsAt: RESET }]
  await endTurn($)
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
})

test('a compaction at the pause that freed nothing says so instead of claiming it worked', async ($, on) => {
  const seen = world(on)
  seen.context = { ...seen.context, tokens: 400_000 }
  // The engine claims 30k, but the first reply after it is as big as before.
  await crossAndWrapUp($, seen)
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(1)
  await endTurn($)
  expect(seen.statuses.at(-1)).toContain('compaction freed nothing')
})

// The engine refuses the pause's compaction for the limit the pause is for; the next window pays for it at the wake.
async function refusedAtPause($: Engine, seen: World): Promise<void> {
  seen.context = { ...seen.context, tokens: 400_000 }
  await crossAndWrapUp($, seen)
  const granted = seen.compactResult
  seen.compactResult = new Error("You've hit your 5-hour limit")
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(1)
  seen.compactResult = granted
}

test('a compaction the pause was refused runs once, after the resume turn ends', LONG, async ($, on) => {
  const seen = world(on)
  await refusedAtPause($, seen)
  expect(seen.notices.join('\n')).toContain('It is tried again once this session resumes')
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
  // The resume goes on as before; the turn it starts ends, and the compaction follows on a warm cache.
  expect(seen.compactions).toHaveLength(1)
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(2)
  expect(seen.compactions[1]).toContain('The session resumed')
  // Settled: later turn ends compact nothing more, even past the setting.
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(2)
})

test('a compaction owed to the wake runs from a timer when an early reset ends the pause at a turn end', LONG,
  async ($, on) => {
    const seen = world(on)
    await refusedAtPause($, seen)
    // Every paused limit reads low in a new window: the turn's end brings the wake forward, inside its own hook.
    const nextWindow = new Date(Date.parse(RESET) + 5 * 3_600_000).toISOString()
    seen.limits = [{ kind: 'five_hour', percentUsed: 10, resetsAt: nextWindow }]
    await endTurn($)
    await seen.clock.advance(2_000)
    expect(seen.compactions).toHaveLength(2)
    expect(resumes(seen)).toHaveLength(1)
  })

test('a resume cancelled before the wake owes no compaction, even when an arm set by hand resumes it', LONG,
  async ($, on) => {
    const seen = world(on)
    await refusedAtPause($, seen)
    await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
    await $.command.run({ command: 'usage-guard', args: 'arm 5h "check CI"' } as never)
    await seen.clock.advance(WAKE - NOW)
    expect(resumes(seen)).toHaveLength(1)
    await endTurn($)
    await seen.clock.advance(1_000)
    expect(seen.compactions).toHaveLength(1)
  })

// The wake resumes, its turn ends, and a second turn ends past the compaction setting.
async function twoTurnsAfterWake($: Engine, seen: World): Promise<void> {
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
  await endTurn($)
  await seen.clock.advance(1_000)
  seen.context = { ...seen.context, tokens: 400_000 }
  await endTurn($)
  await seen.clock.advance(1_000)
}

test('a compaction owed to the wake is settled untried when the context is under the setting by then', LONG,
  async ($, on) => {
    const seen = world(on)
    await refusedAtPause($, seen)
    // Compacted by another path since the refusal: 10% of the window, under the default 35%.
    seen.context = { ...seen.context, tokens: 100_000 }
    await twoTurnsAfterWake($, seen)
    expect(seen.compactions).toHaveLength(1)
  })

test('a compaction owed to the wake runs once when another turn ends while it runs', LONG, async ($, on) => {
  const seen = world(on)
  await refusedAtPause($, seen)
  await seen.clock.advance(WAKE - NOW)
  const granted = seen.compactResult
  let finish = (_: unknown) => {}
  seen.compactResult = new Promise(resolve => (finish = resolve)) as never
  await endTurn($)
  await seen.clock.advance(1_000)
  await endTurn($)
  await seen.clock.advance(1_000)
  finish(granted)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(2)
})

test('a session whose work another session resumed owes no compaction after the wake', LONG, async ($, on) => {
  const seen = world(on)
  await refusedAtPause($, seen)
  // Another session took this one's saved work over: it made this session's resume claim.
  seen.claims.add(`resume-${KEY}-sess-a`)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(0)
  await endTurn($)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(1)
})

test('a compaction owed to the wake waits out a turn that starts before it, and runs after it', LONG,
  async ($, on) => {
    const seen = world(on)
    await refusedAtPause($, seen)
    await seen.clock.advance(WAKE - NOW)
    await endTurn($)
    await $.turn.start({ turnId: 't2', prompt: 'next' } as never)
    await seen.clock.advance(1_000)
    expect(seen.compactions).toHaveLength(1)
    await endTurn($)
    await seen.clock.advance(1_000)
    expect(seen.compactions).toHaveLength(2)
  })

test('a compaction owed to the wake is tried once: a refusal there is not retried', LONG, async ($, on) => {
  const seen = world(on)
  await refusedAtPause($, seen)
  seen.compactResult = { skip: 'blocked by a hook' } as never
  await twoTurnsAfterWake($, seen)
  expect(seen.compactions).toHaveLength(2)
})

test('a compaction owed to the wake is dropped by a /clear, which emptied that context', LONG, async ($, on) => {
  const seen = world(on)
  await refusedAtPause($, seen)
  seen.sessionId = 'sess-b'
  // Work after the /clear saves the arm, debt and all, under the new id too.
  await doWork($)
  await endTurn($)
  await seen.clock.advance(1_000)
  await twoTurnsAfterWake($, seen)
  expect(seen.compactions).toHaveLength(1)
})

const status = async ($: Engine) =>
  ((await $.command.run({ command: 'usage-guard', args: '' } as never)) as { text: string }).text

test(
  'arm with compact compacts a moment later, whatever the context size, then resumes later',
  LONG,
  async ($, on) => {
  const seen = world(on)
  seen.context = { ...seen.context, tokens: 400_000 }
  await start($)
  const answer = await $.command.run({ command: 'usage-guard', args: 'arm 5h compact' } as never)
  const { text } = answer as { text: string }
  expect(text).toContain('Armed: this session resumes')
  expect(text).toContain('Compacting this session in a moment')
  // Never inside the command: the engine refuses a compaction under the hook that runs it.
  expect(seen.compactions).toEqual([])
  await seen.clock.advance(1_000)
  expect(seen.compactions).toHaveLength(1)
  // /usage-guard repeats how it went, for a surface the transcript note does not reach.
  expect(await status($)).toContain('Compacted from 400k tokens; the new size shows after the next reply.')
  seen.context = { ...seen.context, tokens: 125_000 }
  await endTurn($)
  expect(await status($)).toContain('Compacted: context went from 400k to 125k tokens.')
  await seen.clock.advance(WAKE - NOW - 1_000)
  expect(resumes(seen)).toHaveLength(1)
})

test('arm with compact that the engine refuses or a hook vetoes still arms, and says so', async ($, on) => {
  const seen = world(on)
  await start($)
  seen.compactResult = new Error('a turn is running')
  await $.command.run({ command: 'usage-guard', args: 'arm 5h compact' } as never)
  await seen.clock.advance(1_000)
  expect(await status($)).toMatch(/Armed to resume at .*\nLast compaction, .*: Not compacted: /)
  seen.compactResult = { skip: 'blocked by a hook' }
  await $.command.run({ command: 'usage-guard', args: 'arm 5h compact' } as never)
  await seen.clock.advance(1_000)
  expect(await status($)).toContain('Not compacted: blocked by a hook')
})

test('arm with compact waits out a turn that starts before it comes due, and runs after it', async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h compact' } as never)
  await $.turn.start({ turnId: 't2', prompt: 'a plugin prompt' } as never)
  await seen.clock.advance(1_000)
  expect(seen.compactions).toEqual([])
  await endTurn($)
  await seen.clock.advance(1_000)

  expect(seen.compactions).toHaveLength(1)
  expect(await status($)).not.toContain('Not compacted')
})

test('arm with an unquoted word arms nothing and shows the quoted form', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  const answer = await $.command.run({ command: 'usage-guard', args: 'arm 5h now' } as never)
  const quoted = 'Put the reason in double quotes: /usage-guard arm 5h "now"'
  expect(answer).toEqual(expect.objectContaining({ text: quoted }))
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
  expect(seen.compactions).toEqual([])
})

test('a pause compacts only with the setting on, at or above it, and with the wake past the cache life', () => {
  const fill = (percent: number) => ({ tokens: percent * 10_000, percent })
  const far = NOW + CACHE_LIFE_MS + 1
  expect(shouldCompactAtPause(fill(25), 25, far, NOW)).toBe(true)
  expect(shouldCompactAtPause(fill(24), 25, far, NOW)).toBe(false)
  expect(shouldCompactAtPause(fill(100), 0, far, NOW)).toBe(false)
  expect(shouldCompactAtPause(undefined, 25, far, NOW)).toBe(false)
  expect(shouldCompactAtPause(fill(50), 25, NOW + CACHE_LIFE_MS, NOW)).toBe(false)
})

test('a compaction is measured by the first reply after it, never by the engine own count', () => {
  const messages = [{ role: 'user' as const, text: 's', toolUses: [] }]
  const ran = outcomeOf({ messages, tokensBefore: 193_000, tokensAfter: 22_000 }, 192_000)
  expect(outcomeText(ran)).toBe('Compacted from 192k tokens; the new size shows after the next reply.')
  expect(outcomeText(outcomeOf({ messages }))).toBe('Compacted; the new size shows after the next reply.')
  expect(outcomeText(measured(192_000, 125_000))).toBe('Compacted: context went from 192k to 125k tokens.')
  expect(outcomeText(measured(100_000, 100_000))).toBe(
    'The compaction did not free context (100k before, 100k after), so the session keeps its full context.',
  )
  expect(outcomeText(outcomeOf({ skip: 'vetoed' }))).toBe('Not compacted: vetoed')
})

// This session's list as the tasks mod keeps it.
function tasksFile(seen: World, tasks: { status: string; hold?: string }[]): void {
  seen.hasTasksMod = true
  seen.files.set(`${TASKS_DIR}/${seen.sessionId}.json`, JSON.stringify({ session: seen.sessionId, tasks }))
}

const arm5h = async ($: Engine) =>
  ((await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)) as { text: string }).text

test('an arm with nothing pending is set, says so, and the card keeps it', LONG, async ($, on) => {
  const seen = world(on)
  tasksFile(seen, [{ status: 'completed' }, { status: 'pending', hold: 'Alex at the PC' }])
  await start($)
  const text = await arm5h($)
  expect(text).toContain('Armed: this session resumes')
  expect(text).toContain(EMPTY_ARM_NOTE)
  const ui = await mountCard($)
  expect(await ui.find({ key: 'usage-arm-question' })).toBeDefined()
  // The question already says when the session wakes: the slim line waits for the answer.
  expect(await ui.find({ key: 'usage-arm-line' })).toBeUndefined()
  await ui.press({ key: 'usage-arm-keep' })
  expect(await ui.find({ key: 'usage-arm-question' })).toBeUndefined()
  expect(await ui.find({ key: 'usage-arm-line' })).toBeDefined()
  // The press answers: a confirmation takes the card's place until dismissed.
  expect(await ui.find({ type: 'Text', text: /^Kept: this session resumes at Fri 2026-10-02 12:02/ })).toBeDefined()
  await ui.press({ key: 'usage-arm-note-dismiss' })
  expect(await ui.find({ key: 'usage-arm-note' })).toBeUndefined()
  // Kept: the arm still wakes the session, with the one-line prompt since nothing is pending.
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
  expect(quietWakes(seen)).toHaveLength(1)
})

test("an arm with nothing pending is dropped by the card's cancel", LONG, async ($, on) => {
  const seen = world(on)
  tasksFile(seen, [])
  await start($)
  await arm5h($)
  const ui = await mountCard($)
  await ui.press({ key: 'usage-arm-cancel' })
  expect(await ui.find({ key: 'usage-arm-question' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Disarmed: this session will not resume on its own\.$/ })).toBeDefined()
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('a standing arm shows a slim line with its wake, and its Disarm drops the arm', LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  const ui = await mountCard($)
  expect(await ui.find({ key: 'usage-arm-line' })).toBeUndefined()
  await arm5h($)
  await ui.redraw()
  const line = /^⏰ resumes Fri 12:02 · after the 5-hour reset · used 5-hour 40%/
  expect(lineColor(await ui.find({ type: 'Text', text: line }))).toBe('blue')
  await ui.press({ key: 'usage-arm-disarm' })
  expect(await ui.find({ key: 'usage-arm-line' })).toBeUndefined()
  // The press answers as the card's cancel does.
  expect(await ui.find({ type: 'Text', text: /^Disarmed: this session will not resume on its own\.$/ })).toBeDefined()
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('the slim line gives way to the pause card, which already says when work resumes', async ($, on) => {
  const seen = world(on)
  await crossAndWrapUp($, seen)
  await arm5h($)
  const ui = await mountCard($)
  expect(await ui.find({ key: 'usage-card' })).toBeDefined()
  expect(await ui.find({ key: 'usage-arm-line' })).toBeUndefined()
})

test("with the pause card dismissed, the slim line names the pause's resume of the saved work", async ($, on) => {
  const seen = world(on)
  await crossAndWrapUp($, seen)
  const ui = await mountCard($)
  await ui.press({ key: 'usage-dismiss' })
  await ui.redraw()
  const line = /^⏰ resumes Fri 12:02 · after the 5-hour reset · used 5-hour 96%/
  // The usage limit set this wake, so the line is red, apart from an arm the person set.
  expect(lineColor(await ui.find({ type: 'Text', text: line }))).toBe('red')
})

// A weekly pause until 12:02 over a 5-hour arm due at 11:02, at 10:00.
async function armInsidePause($: Engine, seen: World): Promise<void> {
  await start($)
  await doWork($)
  const fiveHourReset = new Date(NOW + 60 * 60_000).toISOString()
  seen.limits = [
    { kind: 'five_hour', percentUsed: 40, resetsAt: fiveHourReset },
    { kind: 'seven_day', percentUsed: 97, resetsAt: RESET },
  ]
  await endTurn($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
}

test('an arm set by hand due inside a pause says so, notifies, and resumes with the pause', LONG, async ($, on) => {
  const seen = world(on)
  await armInsidePause($, seen)
  // Before it comes due, the line already names when the session resumes: the pause's wake.
  const early = await mountCard($)
  await early.press({ key: 'usage-dismiss' })
  await early.redraw()
  expect(await early.find({ type: 'Text', text: /^⏰ resumes Fri 12:02 · with the pause/ })).toBeDefined()
  for (let step = 0; step < 7; step++) await seen.clock.advance(10 * 60_000)
  const said =
    'The wake you armed for Fri 2026-10-02 11:02 (America/Phoenix), after the 5-hour reset, came while a usage ' +
    'pause still holds on this account, until Fri 2026-10-02 12:02 (America/Phoenix). This session resumes ' +
    'then, with the pause.'
  expect(seen.notified).toEqual([said])
  expect(seen.notices).toContain(said)
  const ui = await mountCard($)
  // Still the person's own arm, moved onto the pause's wake: it keeps their colour.
  expect(lineColor(await ui.find({ type: 'Text', text: /^⏰ resumes Fri 12:02 · with the pause/ }))).toBe('blue')
})

test('a resume another session brought forward goes out with no wake still named', LONG, async ($, on) => {
  const seen = world(on)
  await crossAndWrapUp($, seen)
  await seen.clock.advance(10 * 60_000)
  // Another session saw an early reset: the shared pause now wakes at once.
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pauseOf(seen), wakeAt: NOW + 10 * 60_000 }))
  await seen.clock.advance(60_000)
  expect(resumes(seen)).toHaveLength(1)
  expect(seen.wakesAtPrompt.at(-1)).toBeNull()
})

test('an arm held by a pause that is extended again is not announced twice', LONG, async ($, on) => {
  const seen = world(on)
  await armInsidePause($, seen)
  for (let step = 0; step < 7; step++) await seen.clock.advance(10 * 60_000)
  expect(seen.notified).toHaveLength(1)
  // Another session extends the pause past the moved arm's wake.
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pauseOf(seen), wakeAt: WAKE + 3 * 60 * 60_000 }))
  for (let step = 0; step < 3; step++) await seen.clock.advance(10 * 60_000)
  expect(seen.notified).toHaveLength(1)
})

test('of two instances of the mod, only the one that wins the claim announces a held arm', LONG, async ($, on) => {
  const seen = world(on)
  await armInsidePause($, seen)
  // The instance a hot reload left behind already announced it.
  seen.claims.add(`held-${NOW + 2 * 60_000 + 60 * 60_000}-sess-a`)
  for (let step = 0; step < 7; step++) await seen.clock.advance(10 * 60_000)
  expect(seen.notified).toEqual([])
})

test("the pause card's buttons wrap, so none runs off a narrow card", async ($, on) => {
  const seen = world(on)
  await crossAndWrapUp($, seen)
  const ui = await mountCard($)
  const row = (await ui.find({ key: 'usage-card-buttons' })) as never as { props: Record<string, unknown> } | undefined
  expect(row?.props.flexWrap).toBe('wrap')
})

test('an arm with nothing pending in a session that never made a list still asks', async ($, on) => {
  const seen = world(on)
  seen.hasTasksMod = true
  await start($)
  expect(await arm5h($)).toContain(EMPTY_ARM_NOTE)
})

test('an arm with an open task, or without the tasks mod to tell, asks nothing', async ($, on) => {
  const seen = world(on)
  await start($)
  // No tasks mod: whether anything is pending is not known, so nothing is said.
  expect(await arm5h($)).not.toContain(EMPTY_ARM_NOTE)
  tasksFile(seen, [{ status: 'in_progress' }])
  expect(await arm5h($)).not.toContain(EMPTY_ARM_NOTE)
  const ui = await mountCard($)
  expect(await ui.find({ key: 'usage-arm-question' })).toBeUndefined()
})

test('open tasks are the ones not completed, not dropped and not on hold', () => {
  const list = (tasks: unknown[]) => JSON.stringify({ tasks })
  expect(countOpenTasks(list([]))).toBe(0)
  expect(countOpenTasks(list([{ status: 'pending' }, { status: 'in_progress' }]))).toBe(2)
  expect(countOpenTasks(list([{ status: 'completed' }]))).toBe(0)
  expect(countOpenTasks(list([{ status: 'pending', hold: 'a decision' }]))).toBe(0)
  expect(countOpenTasks(list([{ status: 'pending', droppedAt: 1 }]))).toBe(0)
  expect(countOpenTasks('not json')).toBeUndefined()
  expect(countOpenTasks('{}')).toBeUndefined()
})

test('an arm set beside open tasks still resumes fully after a /clear starts an empty list', LONG, async ($, on) => {
  const seen = world(on)
  tasksFile(seen, [{ status: 'in_progress' }])
  await start($)
  await arm5h($)
  seen.sessionId = 'sess-b'
  await $.turn.start({ turnId: 't2', prompt: 'next' } as never)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
  expect(quietWakes(seen)).toEqual([])
})

// Hours of minute checks run through: the long limit.
test('an arm a longer pause moves keeps the session it was set in, and still resumes fully', LONG, async ($, on) => {
  const seen = world(on)
  tasksFile(seen, [{ status: 'in_progress' }])
  await start($)
  await arm5h($)
  seen.sessionId = 'sess-b'
  await $.turn.start({ turnId: 't2', prompt: 'next' } as never)
  // Another session paused for the weekly reset, past this arm's wake.
  const resetsAt = new Date(Date.parse(RESET) + 3_600_000).toISOString()
  const wakeAt = Date.parse(resetsAt) + 2 * 60_000
  const pause = { status: 'active', kinds: ['seven_day'], percentUsed: 97, resetsAt, wakeAt, triggeredBy: 'sess-c' }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
  expect(parseSavedArm(seen.files.get(ARM_FILE.replace('sess-a', 'sess-b')) ?? '')?.armedIn).toBe('sess-a')
  await seen.clock.advance(wakeAt - WAKE)
  expect(resumes(seen)).toHaveLength(1)
  expect(quietWakes(seen)).toEqual([])
})

test(
  'a pause resume still counts the arming session after the arm is cleared midway',
  LONG,
  async ($, on) => {
  const seen = world(on)
  tasksFile(seen, [{ status: 'in_progress' }])
  await start($)
  await arm5h($)
  seen.sessionId = 'sess-b'
  await $.turn.start({ turnId: 't2', prompt: 'next' } as never)
  const pause = { status: 'active', kinds: ['five_hour'], percentUsed: 97, resetsAt: RESET, wakeAt: WAKE }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...pause, triggeredBy: 'sess-c' }))
  await seen.clock.advance(60_000)
  // The arm's own timer clears the arm while the pause's resume waits on its claim helper.
  seen.duringClaim = name => {
    if (name.startsWith('resume-')) void $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  }
  await seen.clock.advance(WAKE - NOW - 60_000)
  expect(resumes(seen)).toHaveLength(1)
  expect(quietWakes(seen)).toEqual([])
})

test(
  'an armed session with nothing pending gets the one-line prompt at a pause reset too',
  LONG,
  async ($, on) => {
  const seen = world(on)
  tasksFile(seen, [])
  await start($)
  await arm5h($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
  expect(quietWakes(seen)).toHaveLength(1)
})

const savedArm = (seen: World) => seen.files.get(ARM_FILE)

test('an arm is saved for a restart, and a disarm drops the saved copy', async ($, on) => {
  const seen = world(on)
  await start($)
  await arm5h($)
  expect(parseSavedArm(savedArm(seen) ?? '')).toEqual(
    expect.objectContaining({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }),
  )
  await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  expect(savedArm(seen)).toBe('null')
})

test('a failed attempt to make the arms folder is tried again at the next save', async ($, on) => {
  const seen = world(on)
  seen.mkdirFailures = 1
  await start($)
  await arm5h($)
  expect(savedArm(seen)).toBeUndefined()
  await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  await arm5h($)
  expect(parseSavedArm(savedArm(seen) ?? '')?.wakeAt).toBe(WAKE)
})

test('a /clear move that fails to save keeps the old file named, so a disarm still clears it', async ($, on) => {
  const seen = world(on)
  on('classic.SessionStart', () => ({}) as never)
  await start($)
  await arm5h($)
  seen.isArmsDirMissing = true
  seen.sessionId = 'sess-b'
  await $.classic.SessionStart({ source: 'clear', session_id: 'sess-b' })
  expect(parseSavedArm(savedArm(seen) ?? '')?.wakeAt).toBe(WAKE)
  seen.isArmsDirMissing = false
  await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  expect(savedArm(seen)).toBe('null')
})

test('a disarm after a /clear also drops the copy saved under the old session id', async ($, on) => {
  const seen = world(on)
  await start($)
  await arm5h($)
  seen.sessionId = 'sess-b'
  await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  expect(savedArm(seen)).toBe('null')
})

test('a /clear moves the saved arm to the new session id at once, before any turn', async ($, on) => {
  const seen = world(on)
  on('classic.SessionStart', () => ({}) as never)
  await start($)
  await arm5h($)
  seen.sessionId = 'sess-b'
  await $.classic.SessionStart({ source: 'clear', session_id: 'sess-b' })
  expect(parseSavedArm(seen.files.get(ARM_FILE.replace('sess-a', 'sess-b')) ?? '')?.wakeAt).toBe(WAKE)
  expect(savedArm(seen)).toBe('null')
})

test('a /clear right after a hot reload moves the saved arm and clears the old copy', async ($, on) => {
  const seen = world(on)
  on('classic.SessionStart', () => ({}) as never)
  // A reload starts the module over but keeps plugin state: the test holds the arm's state the way the
  // engine would, with the arm also on disk under this id, and nothing has run in the new module yet.
  const arm = { kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE, session: 'sess-a' }
  let held: unknown = arm
  let version = 1
  const isArm = (e: unknown) => (e as { key: string }).key === 'armed'
  on('state.get', (_, e, next) => (isArm(e) ? { value: { value: held, version } as never } : next(e)))
  on('state.set', (_, e, next) => {
    if (!isArm(e)) return next(e)
    held = (e as { value: unknown }).value
    return { value: { isSet: true, version: ++version } as never }
  })
  seen.files.set(ARM_FILE, JSON.stringify(arm))
  seen.sessionId = 'sess-b'
  await $.classic.SessionStart({ source: 'clear', session_id: 'sess-b' })
  const moved = () => parseSavedArm(seen.files.get(ARM_FILE.replace('sess-a', 'sess-b')) ?? '')?.wakeAt
  expect(moved()).toBe(WAKE)
  expect(savedArm(seen)).toBe('null')
  // The first turn after it restarts the timers and leaves both files as they are.
  await $.turn.start({ turnId: 't2', prompt: 'next' } as never)
  expect(moved()).toBe(WAKE)
  expect(savedArm(seen)).toBe('null')
})

test('after a /clear, the next turn moves the saved arm to the new session id', async ($, on) => {
  const seen = world(on)
  await start($)
  await arm5h($)
  seen.sessionId = 'sess-b'
  await $.turn.start({ turnId: 't2', prompt: 'next' } as never)
  expect(parseSavedArm(seen.files.get(ARM_FILE.replace('sess-a', 'sess-b')) ?? '')?.wakeAt).toBe(WAKE)
  expect(savedArm(seen)).toBe('null')
})

test('after a /clear while idle, the minute check moves the saved arm to the new session id', async ($, on) => {
  const seen = world(on)
  await start($)
  await arm5h($)
  seen.sessionId = 'sess-b'
  await seen.clock.advance(60_000)
  expect(parseSavedArm(seen.files.get(ARM_FILE.replace('sess-a', 'sess-b')) ?? '')?.wakeAt).toBe(WAKE)
  expect(savedArm(seen)).toBe('null')
})

test('a session started again before its wake schedules the saved arm', LONG, async ($, on) => {
  const seen = world(on)
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }))
  await start($)
  await seen.clock.advance(WAKE - NOW - 1)
  expect(resumes(seen)).toEqual([])
  await seen.clock.advance(1)
  expect(resumes(seen)).toHaveLength(1)
  expect(savedArm(seen)).toBe('null')
})

test('a session started again within the catch-up window resumes at once', async ($, on) => {
  const seen = world(on)
  const missed = new Date(NOW - 2 * 3_600_000).toISOString()
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: missed, wakeAt: NOW - 29 * 60_000 }))
  await start($)
  await seen.clock.advance(1)
  expect(resumes(seen)).toHaveLength(1)
  expect(savedArm(seen)).toBe('null')
})

// The mod's settings file and its manifest, as the main module reads them before any prompt.
function settingsFile(seen: World, values: Record<string, unknown>): void {
  seen.files.set('C:/Users/me/.claude/mods-data/usage-guard/settings.json', JSON.stringify(values))
  const userConfig = { catchUpMinutes: { type: 'number' }, wrapUpAt: { type: 'number' } }
  seen.manifest = JSON.stringify({ userConfig })
}

test('a session started again reads the catch-up window from the settings file before any prompt', async ($, on) => {
  const seen = world(on)
  settingsFile(seen, { catchUpMinutes: 120 })
  const missed = new Date(NOW - 3 * 3_600_000).toISOString()
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: missed, wakeAt: NOW - 60 * 60_000 }))
  await start($)
  await seen.clock.advance(1)
  expect(resumes(seen)).toHaveLength(1)
})

test('an idle session takes a new wrap-up line from the settings file at the next minute check', async ($, on) => {
  const seen = world(on)
  await start($)
  await doWork($)
  await endTurn($)
  expect(wrapUps(seen)).toEqual([])
  settingsFile(seen, { wrapUpAt: 35 })
  await seen.clock.advance(60_000)
  expect(wrapUps(seen)).toHaveLength(1)
})

test('/usage-guard set after an idle hot reload still restarts the saved arm and its timer', LONG, async ($, on) => {
  const seen = world(on)
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }))
  await $.command.run({ command: 'usage-guard', args: 'set' } as never)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test(
  'a session started again past the catch-up window drops the saved arm and resumes nothing',
  LONG,
  async ($, on) => {
  const seen = world(on)
  const missed = new Date(NOW - 2 * 3_600_000).toISOString()
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: missed, wakeAt: NOW - 31 * 60_000 }))
  await start($)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
  expect(savedArm(seen)).toBe('null')
})

test('a saved arm is scheduled ahead, caught up within the window, and dropped past it or with catch-up off', () => {
  const minute = 60_000
  expect(catchUpOf(NOW + 1, NOW, 30)).toBe('schedule')
  expect(catchUpOf(NOW, NOW, 30)).toBe('fire')
  expect(catchUpOf(NOW - 30 * minute, NOW, 30)).toBe('fire')
  expect(catchUpOf(NOW - 30 * minute - 1, NOW, 30)).toBe('drop')
  expect(catchUpOf(NOW - 1, NOW, 0)).toBe('drop')
  expect(catchUpOf(NOW + 1, NOW, 0)).toBe('schedule')
})

test('only a whole arm reads back from its file', () => {
  const arm = { kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }
  expect(parseSavedArm(JSON.stringify(arm))).toEqual({ ...arm, isQuestioned: false })
  const set = { ...arm, armedIn: 'sess-a', session: 'sess-b' }
  expect(parseSavedArm(JSON.stringify(set))).toEqual({ ...arm, isQuestioned: false, armedIn: 'sess-a' })
  expect(parseSavedArm('null')).toBeUndefined()
  expect(parseSavedArm('{"kind":"five_hour","resetsAt":"x"}')).toBeUndefined()
  expect(parseSavedArm('not json')).toBeUndefined()
})

const phone = async ($: Engine) =>
  ((await $.command.run({ command: 'usage-guard', args: 'phone' } as never)) as { text: string }).text.split('\n')

test('/usage-guard phone gives the status as text, in green with no pause', async ($, on) => {
  world(on)
  await start($)
  expect(await phone($)).toEqual([
    '🟩 No usage pause. Sessions wrap up at 95% of any plan window.',
    '/usage-guard help for more',
  ])
})

test('/usage-guard phone shows the pause and the card the PC draws above the prompt', async ($, on) => {
  const seen = world(on)
  await start($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  const lines = await phone($)
  expect(lines[0]).toMatch(/^🟨 Paused: 5-hour at 97%\. Resumes at Fri 2026-10-02 12:02/)
  expect(lines[1]).toBe(`🟨 ${cardOf(seen)?.text}`)
  expect(lines.at(-1)).toBe('/usage-guard help for more')
})

test('/usage-guard phone carries the question about an arm with nothing pending', async ($, on) => {
  const seen = world(on)
  tasksFile(seen, [])
  await start($)
  await arm5h($)
  const lines = await phone($)
  expect(lines[0]).toContain('Armed to resume at Fri 2026-10-02 12:02')
  expect(lines).toContain(`🟨 ${EMPTY_ARM_NOTE}`)
})

test('after a hot reload while idle, a command restores the saved arm and its timer', LONG, async ($, on) => {
  const seen = world(on)
  // The reload emptied the module and its state, and no turn has run since: only the saved copy is left.
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }))
  expect(await status($)).toContain('Armed to resume at Fri 2026-10-02 12:02')
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test(
  'after a hot reload in the middle of a turn, its end restores the saved arm and its timer',
  LONG,
  async ($, on) => {
  const seen = world(on)
  // The turn started in the module before the reload; only its end reaches the new one.
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }))
  await endTurn($)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test('a disarm that lands while a reloaded start is still restoring the saved arm drops it', LONG, async ($, on) => {
  const seen = world(on)
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }))
  // The reload's start reads the saved arm; the disarm lands during that read and waits for the start,
  // which holds the read until the disarm is answered, or a moment if the disarm waits for it.
  let disarm: Promise<unknown> | undefined
  seen.duringRead = path => {
    if (path !== ARM_FILE || disarm) return
    disarm = $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
    return Promise.race([disarm, moment()])
  }
  await start($)
  expect(((await disarm) as { text: string }).text).toContain('Disarmed')
  expect(savedArm(seen)).toBe('null')
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('after a hot reload while idle, disarm finds the saved arm and drops it', LONG, async ($, on) => {
  const seen = world(on)
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }))
  const answer = (await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)) as { text: string }
  expect(answer.text).toContain('Disarmed')
  expect(savedArm(seen)).toBe('null')
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('a start after a reload restores the saved arm even when the command is refused', LONG, async ($, on) => {
  const seen = world(on)
  seen.refuseRegister = true
  seen.files.set(ARM_FILE, JSON.stringify({ kind: 'five_hour', resetsAt: RESET, wakeAt: WAKE }))
  await start($)
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toHaveLength(1)
})

test('a bare /usage-guard typed over Remote Control answers with the phone text', async ($, on) => {
  world(on)
  await start($)
  const bridge = { command: 'usage-guard', args: '', origin: { kind: 'bridge' } }
  const answer = (await $.command.run(bridge as never)) as { text: string }
  expect(answer.text.split('\n')).toEqual([
    '🟩 No usage pause. Sessions wrap up at 95% of any plan window.',
    '/usage-guard help for more',
  ])
})
