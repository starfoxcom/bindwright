import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import {
  hasEngineWake,
  ciWatchState,
  hasPendingWake,
  isPast,
  isPauseHolding,
  keepGoingText,
  mentionsCompaction,
  compactLine,
  PUSH_RESTART_MS,
  WATCH_LIMIT_MS,
  WATCH_SILENCE_MS,
  workable,
} from '../hooks/keepgoing'
import type { Mirror, MirrorTask } from '../hooks/mirror'

// Keep going: a turn that ends with work nobody waits for gets a prompt to carry on.

const DATA = 'C:/Users/me/.claude/mods-data'
const MIRROR_FILE = `${DATA}/tasks/sess-a.json`
const task = (id: string, status: MirrorTask['status'], more: Partial<MirrorTask> = {}): MirrorTask => ({
  id,
  subject: `task ${id}`,
  status,
  createdTurn: 1,
  ...more,
})
const mirrorOf = (tasks: MirrorTask[], changedAt = 1): Mirror => ({
  session: 'sess-a',
  updatedAt: 1,
  changedAt,
  turn: 1,
  tasks,
})

test('workable: open tasks with no hold and nothing open before them, the one in progress first', () => {
  const list = mirrorOf([
    task('1', 'completed'),
    task('2', 'pending'),
    task('3', 'pending', { hold: 'Alex' }),
    task('4', 'in_progress'),
    task('5', 'pending', { blockedBy: ['2'] }),
    task('6', 'pending', { blockedBy: ['1'] }),
    task('7', 'pending', { droppedAt: 1 }),
  ])
  expect(workable(list).map(t => t.id)).toEqual(['4', '2', '6'])
  expect(workable(mirrorOf([task('1', 'pending', { hold: 'x' })]))).toEqual([])
})

test('a CI watch still running, or settled and not yet sent, is a pending wake', async () => {
  expect(hasPendingWake(undefined)).toBe(false)
  expect(hasPendingWake('{ broken')).toBe(false)
  expect(hasPendingWake(JSON.stringify({ watches: [] }))).toBe(false)
  expect(hasPendingWake(JSON.stringify({ watches: [{ outcome: 'passed' }] }))).toBe(false)
  expect(hasPendingWake(JSON.stringify({ watches: [{}] }))).toBe(true)
  expect(hasPendingWake(JSON.stringify({ watches: [{ outcome: 'failed', wakePending: true }] }))).toBe(true)
  const ciWatch = async (files: Record<string, string>) => ciWatchState(async name => files[name], 's1')
  const runs = JSON.stringify({ workflowRuns: [{}] })
  const noWatch = JSON.stringify({ watches: [] })
  expect(hasPendingWake(await ciWatch({ 's1.json': noWatch, 's1.runs.json': runs }))).toBe(true)
  expect(hasPendingWake(await ciWatch({ 's1.runs.json': runs }))).toBe(true)
  expect(hasPendingWake(await ciWatch({ 's1.json': noWatch, 's1.runs.json': '{ broken' }))).toBe(false)
})

// A watch whose poller stopped never wakes the session, so it stops holding the prompt back.
test('a watch nobody polls any more is no pending wake', () => {
  const NOW = 100 * 60_000
  const watch = (fields: object) => JSON.stringify({ watches: [fields] })
  const cases: [string, object, boolean][] = [
    ['polled just now', { polledAt: NOW }, true],
    ['polled at the silence limit', { polledAt: NOW - WATCH_SILENCE_MS }, true],
    ['silent past the limit', { polledAt: NOW - WATCH_SILENCE_MS - 1 }, false],
    ['a held wake, silent past the limit', { outcome: 'passed', wakePending: true, polledAt: 0 }, false],
    ['a slow poller, within three intervals', { polledAt: NOW - 15 * 60_000, pollMs: 5 * 60_000 }, true],
    ['a slow poller, past three intervals', { polledAt: NOW - 15 * 60_000 - 1, pollMs: 5 * 60_000 }, false],
    ['never stamped, started within the hour', { startedAt: NOW - WATCH_LIMIT_MS }, true],
    ['never stamped, started long ago', { startedAt: NOW - WATCH_LIMIT_MS - 1 }, false],
  ]
  for (const [name, fields, expected] of cases)
    expect([name, hasPendingWake(watch(fields), NOW)]).toEqual([name, expected])
})

// Right after a push GitHub can still name the old head: ci-watch stamps the settled watch and restarts it
// at its next poll. Until then the push is a pending wake (PR #304, 2026-10-14: two false prompts).
test('a settled watch pushed to again a moment ago is a pending wake; an old push is not', () => {
  const state = (pushedAt: number) => JSON.stringify({ watches: [{ outcome: 'failed', settledAt: 1_000, pushedAt }] })
  const NOW = 1_000_000
  expect(hasPendingWake(state(NOW - 3_000), NOW)).toBe(true)
  expect(hasPendingWake(state(NOW - PUSH_RESTART_MS), NOW)).toBe(true)
  // The push that settled it, or one long enough ago that the watch would have restarted by now.
  expect(hasPendingWake(state(500), NOW)).toBe(false)
  expect(hasPendingWake(state(NOW - PUSH_RESTART_MS - 1), NOW)).toBe(false)
})

test('a plan-limit pause holds the prompt back until its wake: active, or cancelled by the person', () => {
  const pause = (fields: object) => JSON.stringify(fields)
  expect(isPauseHolding(pause({ status: 'active', wakeAt: 2_000 }), 1_000)).toBe(true)
  // Its wake passed while no session was open: the file still says active.
  expect(isPauseHolding(pause({ status: 'active', wakeAt: 1_000 }), 1_000)).toBe(false)
  expect(isPauseHolding(pause({ status: 'active', wakeAt: 999 }), 1_000)).toBe(false)
  // A cancel declines any automatic resume before the reset; after it, work may go on.
  expect(isPauseHolding(pause({ status: 'cancelled', wakeAt: 2_000 }), 1_000)).toBe(true)
  expect(isPauseHolding(pause({ status: 'cancelled', wakeAt: 999 }), 1_000)).toBe(false)
  expect(isPauseHolding(pause({ status: 'done', wakeAt: 2_000 }), 1_000)).toBe(false)
  expect(isPauseHolding(pause({ status: 'active' }), 1_000)).toBe(false)
  for (const text of [undefined, '', '{ broken']) expect(isPauseHolding(text, 1_000)).toBe(false)
})

test('the prompt names the first task and how many more', () => {
  const text = keepGoingText([task('4', 'in_progress'), task('2', 'pending')])
  expect(text).toContain('task #4 "task 4" (and 1 more with no hold) needs no one')
})

function world(on: On, tasks: MirrorTask[], files: Record<string, string> = {}) {
  const seen = { prompts: [] as string[], origins: [] as (string | undefined)[], files: new Map(Object.entries(files)) }
  seen.files.set(MIRROR_FILE, JSON.stringify(mirrorOf(tasks)))
  const clock = mock.clock(on, { now: 1_000 })
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  on('session.id', () => ({ value: 'sess-a' }))
  on('session.root', () => ({ value: 'C:/Repos/x' }))
  on('fs.read', ($, e) => {
    const path = e.path.replaceAll('\\', '/')
    // The mod's manifest, wherever its folder is, when the test gives one.
    const text = seen.files.get(path) ?? (path.endsWith('/plugin.json') ? seen.files.get(MANIFEST) : undefined)
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', ($, e) => {
    seen.files.set(e.path.replaceAll('\\', '/'), e.text)
    return { value: undefined }
  })
  on('fs.list', () => ({ value: [] }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', ($, e) => {
    seen.prompts.push(e.text)
    seen.origins.push(e.origin?.kind)
    return { text: e.text }
  })
  return { seen, clock }
}
const MANIFEST = 'plugin.json'

async function turnEnds(
  $: Engine,
  clock: { advance: (ms: number) => Promise<unknown> },
  reason = 'answer',
  answer = '',
) {
  await $.turn.start({ turnId: 't' } as never)
  const isAborted = reason === 'aborted'
  await $.turn.complete({ turnId: 't', answer, durationMs: 1, isAborted, reason } as never)
  await clock.advance(5_000)
}

test('a turn that ends with a task in progress gets a prompt to carry on', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')])
  await turnEnds($, clock)
  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toContain('task #1 "task 1" needs no one. Continue it now.')
})

test('no prompt when every open task is on hold, the turn was interrupted, or a wake is pending', async (
  $,
  on,
) => {
  const ciWatch = { [`${DATA}/ci-watch/sess-a.json`]: JSON.stringify({ watches: [{}] }) }
  const { seen, clock } = world(on, [task('1', 'in_progress')], ciWatch)
  await turnEnds($, clock)
  seen.files.delete(`${DATA}/ci-watch/sess-a.json`)
  seen.files.set(`${DATA}/usage-guard/pause.json`, JSON.stringify({ status: 'active', wakeAt: 9e12 }))
  await turnEnds($, clock)
  seen.files.delete(`${DATA}/usage-guard/pause.json`)
  await turnEnds($, clock, 'aborted')
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', metadata: { hold: 'Alex' } } as never)
  await turnEnds($, clock)
  expect(seen.prompts).toEqual([])
})

// The turn ended while a CI watch was due to wake the session, and the wake never came.
test('a wake that never comes is looked at again while the session stays idle', async ($, on) => {
  const watchFile = `${DATA}/ci-watch/sess-a.json`
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [watchFile]: JSON.stringify({ watches: [{}] }) })
  await turnEnds($, clock)
  expect(seen.prompts).toEqual([])
  await clock.advance(5 * 60_000)
  expect(seen.prompts).toEqual([])
  seen.files.set(watchFile, JSON.stringify({ watches: [{ polledAt: -1e9 }] }))
  await clock.advance(5 * 60_000)
  expect(seen.prompts).toEqual([])
  await clock.advance(5 * 60_000)
  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toContain('task #1 "task 1" needs no one. Continue it now.')
})

// After a resume or a sleep the stamp reads old until ci-watch polls again, so a silence is first suspected.
test('a watch silent at a turn end but polled again before the next look prompts nothing', async ($, on) => {
  const watchFile = `${DATA}/ci-watch/sess-a.json`
  const watch = (polledAt: number) => JSON.stringify({ watches: [{ polledAt }] })
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [watchFile]: watch(-1e9) })
  await turnEnds($, clock)
  expect(seen.prompts).toEqual([])
  seen.files.set(watchFile, watch(6_000))
  await clock.advance(5 * 60_000)
  expect(seen.prompts).toEqual([])
})

// A look armed at one turn's end belongs to that turn: an interrupted turn after it leaves nothing to resume.
test('a turn that starts after the look was armed cancels it', async ($, on) => {
  const watchFile = `${DATA}/ci-watch/sess-a.json`
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [watchFile]: JSON.stringify({ watches: [{}] }) })
  await turnEnds($, clock)
  await turnEnds($, clock, 'aborted')
  seen.files.delete(watchFile)
  await clock.advance(10 * 60_000)
  expect(seen.prompts).toEqual([])
})

// A hot reload leaves the old copy's timer running; the copy that saw the last turn owns the look.
test('a look armed by a copy that no longer owns the session does nothing until a turn claims it', async (
  $,
  on,
) => {
  const watchFile = `${DATA}/ci-watch/sess-a.json`
  const watch = JSON.stringify({ watches: [{}] })
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [watchFile]: watch })
  await turnEnds($, clock)
  seen.files.set(`${DATA}/tasks/sess-a.owner`, 'a-newer-copy')
  seen.files.delete(watchFile)
  await clock.advance(10 * 60_000)
  expect(seen.prompts).toEqual([])
  seen.files.set(watchFile, watch)
  await turnEnds($, clock)
  seen.files.delete(watchFile)
  await clock.advance(5 * 60_000)
  expect(seen.prompts).toHaveLength(1)
})

// A resumed session carries its list over, but nobody has been answered yet, so nothing prompts it.
test('a session that starts with work left is not prompted before a turn ends', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')])
  on('command.register', () => ({ value: undefined }) as never)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  await clock.advance(10 * 60_000)
  expect(seen.prompts).toEqual([])
})

// A cancelled automatic resume stays cancelled: the pause is usage-guard's to end, never a look's.
test('a plan-limit pause starts no later look', async ($, on) => {
  const pauseFile = `${DATA}/usage-guard/pause.json`
  const pause = JSON.stringify({ status: 'cancelled', wakeAt: 6_000 + 60_000 })
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [pauseFile]: pause })
  await turnEnds($, clock)
  await clock.advance(10 * 60_000)
  expect(seen.prompts).toEqual([])
})

test('a pause whose wake already passed does not hold the prompt back', async ($, on) => {
  const stale = { [`${DATA}/usage-guard/pause.json`]: JSON.stringify({ status: 'active', wakeAt: 500 }) }
  const { seen, clock } = world(on, [task('1', 'in_progress')], stale)
  await turnEnds($, clock)
  expect(seen.prompts).toHaveLength(1)
})

test('two prompts that change nothing on the list are the last; the person prompting starts over', async (
  $,
  on,
) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')])
  for (let i = 0; i < 4; i++) await turnEnds($, clock)
  expect(seen.prompts).toHaveLength(2)
  // A change to the list counts as progress: the prompts go on.
  await $.tool.call({ tool: 'TaskCreate', subject: 'next', description: 'next' } as never)
  await turnEnds($, clock)
  expect(seen.prompts).toHaveLength(3)
  await turnEnds($, clock)
  await turnEnds($, clock)
  expect(seen.prompts).toHaveLength(4)
  // The mod's own prompts come from a plugin and never start the count over; the person's do.
  expect(seen.origins).toEqual(['plugin', 'plugin', 'plugin', 'plugin'])
  await $.prompt.submit({ text: 'go on', origin: { kind: 'composer' } } as never)
  await turnEnds($, clock)
  expect(seen.prompts.filter(text => text.startsWith('[tasks]'))).toHaveLength(5)
})

// A turn's end with a task that needs no one is refused once, however full the context; on the engine's
// repeat stop, with a wake coming, or with every task on hold, the turn ends.
test('a turn end with a workable task is refused once', async ($, on) => {
  const { seen } = world(on, [task('1', 'in_progress')])
  let below: object = {}
  on('classic.Stop', () => below as never)
  const event = (repeat: boolean) =>
    ({ hook_event_name: 'Stop', stop_hook_active: repeat, background_tasks: [], session_crons: [] }) as never
  const stop = async (repeat = false) => (await $.classic.Stop(event(repeat))) as { block?: string }
  expect((await stop()).block).toContain('task #1 "task 1" needs no one. Continue it now.')
  seen.files.set(`${DATA}/ci-watch/sess-a.json`, JSON.stringify({ watches: [{ startedAt: 1_000 }] }))
  expect(await stop()).not.toHaveProperty('block')
  seen.files.delete(`${DATA}/ci-watch/sess-a.json`)
  expect(await stop(true)).not.toHaveProperty('block')
  // A refusal or a stop from a hook beneath stands as it is.
  below = { block: 'run the tests before you stop' }
  expect((await stop()).block).toBe('run the tests before you stop')
  below = { preventContinuation: true }
  expect(await stop()).not.toHaveProperty('block')
  below = {}
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', metadata: { hold: 'Alex' } } as never)
  expect(await stop()).not.toHaveProperty('block')
})

test('the setting turns it off', { options: { keepGoing: false } }, async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')])
  await turnEnds($, clock)
  expect(seen.prompts).toEqual([])
})

test('background work or a scheduled wake at the turn end is a pending wake', () => {
  expect(hasEngineWake({})).toBe(false)
  expect(hasEngineWake({ background_tasks: [], session_crons: [] })).toBe(false)
  expect(hasEngineWake({ background_tasks: [{ type: 'shell' }] })).toBe(true)
  expect(hasEngineWake({ session_crons: [{ id: 'c' }] })).toBe(true)
})

// From a peer report: a background engine rebuild was running, and its finish would wake the session.
test('no prompt while background work the turn left will wake the session', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')])
  let inFlight: unknown[] = [{ id: 'bh7', type: 'shell', status: 'running', description: 'rebuild' }]
  on('classic.Stop', () => ({}) as never)
  const stop = () => $.classic.Stop({ hook_event_name: 'Stop', background_tasks: inFlight, session_crons: [] } as never)
  await $.turn.start({ turnId: 't' } as never)
  await stop()
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
  await clock.advance(5_000)
  expect(seen.prompts).toEqual([])
  inFlight = []
  await $.turn.start({ turnId: 't' } as never)
  await stop()
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
  await clock.advance(5_000)
  expect(seen.prompts).toHaveLength(1)
})

test('past a line: from the line itself, never on an unknown fill', () => {
  const cases: [string, number | undefined, boolean][] = [
    ['below the line', 0.84999, false],
    ['on the line', 0.85, true],
    ['past it', 0.99, true],
    ['fill unknown', undefined, false],
  ]
  for (const [name, fill, expected] of cases) expect([name, isPast(fill, compactLine(85))]).toEqual([name, expected])
})

test('the compaction line setting: a percent of the point, off at 0 or anything that is no number', () => {
  const cases: [string, unknown, number][] = [
    ['the default', undefined, 0.9],
    ['a set value', 85, 0.85],
    ['the point itself', 100, 1],
    ['off', 0, Number.POSITIVE_INFINITY],
    ['negative', -5, Number.POSITIVE_INFINITY],
    ['not a number', 'soon', Number.POSITIVE_INFINITY],
  ]
  for (const [name, percent, line] of cases) expect([name, compactLine(percent)]).toEqual([name, line])
})

test('a reply that stops on the compaction is told apart from one that names it in passing', () => {
  const cases: [string, boolean][] = [
    ["I'll pick this up after the compaction.", true],
    ['We are near compaction, so stopping here.', true],
    ['Close to the auto-compaction point now.', true],
    ['I will continue once it compacts.', true],
    ['Stopping here before the compaction.', true],
    ["I'll continue once it compacts.\n\nState: steady | ctx 80% · 40k to compact", true],
    ['The context is almost full.', true],
    ['Running low on context, wrapping up.', true],
    ['State: in the groove | ctx 44% · 245k to compact', false],
    ['The compact-handoff mod wrote its summary.', false],
    ['ctx 12% · just compacted 19:28', false],
    ['Compaction tests pass, 100 of 100.', false],
    // Reports of what happens around a compaction, which stop on nothing.
    ['The list is read again after the compaction.', false],
    ['Before the compaction I had verified the hook.', false],
    ['Fixed: the summary written after a compaction names the task.', false],
    ['It does not wait until the context is almost full.', false],
    ['An idle session near the compaction point compacts itself.', false],
    // The compaction has to end the clause: a sentence about compaction code asks for nothing.
    ['I\'ll run the tests after the compaction hook is fixed.', false],
    ['I\'ll open the PR once the compact-handoff tests pass.', false],
    ['Let me know when you want the compaction threshold changed.', false],
    ['I will add the sweep entry when I touch compaction.ts next.', false],
    ['Stopping the old timer fixed the double compaction.', false],
    // The stop fills a whole clause, with the speaker or the context as subject.
    ["All 117 pass, so I'll carry on after the compaction.", true],
    ["Tests pass — I'll continue after the compaction.", true],
    ["I'll pick up where I left off after the compaction.", true],
    ["I'll get back to that after the compaction.", true],
    ["I'll stop here until after the compaction.", true],
    ["(All 117 pass.) Tests pass and I'll continue after the compaction.", true],
    ['Running out of context was the cause, fixed in the reader.', false],
    ["I'll add a test that runs after the compaction.", false],
    ["I'll confirm the list is read again after the compaction.", false],
    ["I'll stop the watcher after the compaction.", false],
    ["I'll wait until the compaction, which the test fakes, has run twice.", false],
    ['The row now turns red as soon as the context is almost full.', false],
    ['Fixed the case where subagents were running out of context.', false],
    ['The context is almost full of fixture output in that test, so I trimmed it.', false],
    ['Root cause: the context is almost full when the row turns red.', false],
    // Every line ends a sentence, read without its markdown.
    ["Done so far:\n- wired the hook\n- added the tests\n\nI'll continue after the compaction.", true],
    ['## Status\n\nStopping here before the compaction.', true],
    ["**Next step**\nI'll resume once the context compacts.", true],
    ["- I'll continue after the compaction.", true],
    ["**All 117 pass.** I'll continue after the compaction.", true],
    ['Done so far:\n- read the list again after the compaction\n- ran the tests', false],
    ["I'll continue after the compaction.\n**State:** steady. ctx 80% · 40k to compact", true],
    ['Checked these phrases:\n- `the context is almost full`', false],
    // Code is never the reply's own words.
    ["Here is the note:\n```\nI'll continue after the compaction.\n```", false],
    ["The fixture is `Done. I'll continue after the compaction.` in the test.", false],
    ["I'll continue after the compaction.\n_State:_ steady. ctx 80% · 40k to compact", true],
    // Only the closing sentences count.
    ["I'll pick this up after the compaction. Then I ran the tests. All 116 pass.", false],
  ]
  for (const [text, expected] of cases) expect([text, mentionsCompaction(text)]).toEqual([text, expected])
})

const CONFIG = 'C:/Users/me/.claude.json'

// The context fill the engine reports, read on each call, and the compaction's answer: a summary, or a
// hook's veto. Each compaction records its instructions and how many prompts had gone out before it; with
// `meanwhile`, what the person does while the summary is written.
type Answer = { veto?: string; meanwhile?: () => Promise<unknown> }
function compaction(on: On, prompts: string[], fill: { tokens: number }, answer: Answer = {}) {
  const compactions: { instructions?: string; promptsBefore: number }[] = []
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: fill.tokens, window: 1_000_000, breakdown: { autoCompactThreshold: 100_000 } },
    },
  }) as never)
  on('session.compact', async ($, e) => {
    compactions.push({ instructions: e.instructions, promptsBefore: prompts.length })
    await answer.meanwhile?.()
    if (answer.veto) return { skip: answer.veto } as never
    return { messages: [{ role: 'user', text: 'SUMMARY', toolUses: [] }] } as never
  })
  return compactions
}

// Sessions kept ending turns near the compaction point with work left; the maintainer asked for the session
// to compact itself there and carry on.
test('near the compaction point the idle session compacts, then gets the prompt', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 90_000 })
  await turnEnds($, clock)
  expect(compactions).toHaveLength(1)
  expect(compactions[0]?.promptsBefore).toBe(0)
  expect(compactions[0]?.instructions).toContain('task #1 "task 1" with its next step')
  expect(seen.prompts).toHaveLength(1)
})

const SKIPPED: [string, number, Record<string, string>, string | undefined, number][] = [
  ['below the line', 80_000, { [CONFIG]: '{}' }, undefined, 0],
  ['auto-compaction off in /config', 90_000, { [CONFIG]: '{"autoCompactEnabled":false}' }, undefined, 0],
  ['the global config unreadable', 90_000, {}, undefined, 0],
  ['a hook vetoes it', 90_000, { [CONFIG]: '{}' }, 'busy', 1],
]
for (const [name, tokens, files, veto, tries] of SKIPPED)
  test(`no compaction when ${name}; the prompt still goes`, async ($, on) => {
    const { seen, clock } = world(on, [task('1', 'in_progress')], files)
    const compactions = compaction(on, seen.prompts, { tokens }, { veto })
    await turnEnds($, clock)
    expect(compactions).toHaveLength(tries)
    expect(seen.prompts).toHaveLength(1)
  })

// Two prompts that changed nothing stop the asking; a compaction is a fresh start, so the asking resumes.
test('a compaction after the prompts ran out sends one more', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const fill = { tokens: 50_000 }
  const compactions = compaction(on, seen.prompts, fill)
  for (let turn = 0; turn < 3; turn++) await turnEnds($, clock)
  expect(seen.prompts).toHaveLength(2)
  fill.tokens = 90_000
  await turnEnds($, clock)
  expect(compactions.map(c => c.promptsBefore)).toEqual([2])
  expect(seen.prompts).toHaveLength(3)
})

// The compaction takes a while, and whatever it answers, the look after it reads everything again: what
// changed meanwhile decides, never what was read before.
type Meanwhile = (env: { $: Engine; seen: { files: Map<string, string> } }) => Promise<unknown>
const PAUSE = JSON.stringify({ status: 'active', wakeAt: 9e12 })
const MEANWHILE: [string, Meanwhile, string[]][] = [
  [
    'the person sends a prompt',
    ({ $ }) => $.prompt.submit({ text: 'stop and look at this', origin: { kind: 'composer' } } as never),
    ['stop and look at this'],
  ],
  [
    'a plan-limit pause starts',
    async ({ seen }) => seen.files.set(`${DATA}/usage-guard/pause.json`, PAUSE),
    [],
  ],
  [
    'a newer copy of the mod takes the session',
    async ({ seen }) => seen.files.set(`${DATA}/tasks/sess-a.owner`, 'a-newer-copy'),
    [],
  ],
  [
    'the last task goes on hold',
    ({ $ }) => $.tool.call({ tool: 'TaskUpdate', taskId: '1', metadata: { hold: 'Alex' } } as never),
    [],
  ],
]
for (const [event, meanwhile, prompts] of MEANWHILE)
  for (const veto of [undefined, 'busy'])
    test(`${event} while the session compacts${veto ? ' and a hook vetoes it' : ''}: no stale prompt`, async (
      $,
      on,
    ) => {
      const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
      compaction(on, seen.prompts, { tokens: 90_000 }, { veto, meanwhile: () => meanwhile({ $, seen }) })
      await turnEnds($, clock)
      expect(seen.prompts).toEqual(prompts)
    })

// A context that refills past the line while the list stays as it is compacts once; the prompts' cap holds.
test('one compaction per state of the list', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 90_000 })
  for (let turn = 0; turn < 5; turn++) await turnEnds($, clock)
  expect(compactions).toHaveLength(1)
  expect(seen.prompts).toHaveLength(2)
})

// The maintainer: when a turn keeps mentioning the compaction, that is the time to compact and carry on.
const STOPS_ON_IT = "I'll pick this up after the compaction."

test('a reply that stops on the compaction past half the point compacts, then gets the prompt', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 60_000 })
  await turnEnds($, clock, 'answer', STOPS_ON_IT)
  expect(compactions.map(c => c.promptsBefore)).toEqual([0])
  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toContain('task #1 "task 1" needs no one')
})

test('under half the point a mention compacts nothing', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 40_000 })
  await turnEnds($, clock, 'answer', STOPS_ON_IT)
  expect(compactions).toEqual([])
  expect(seen.prompts).toHaveLength(1)
})

// Every task on hold: no keep-going prompt would come, so the one after the compaction asks for the open step.
test('with every task on hold, the compaction a mention asked for is followed by the open-step prompt', async (
  $,
  on,
) => {
  const { seen, clock } = world(on, [task('1', 'pending', { hold: 'CI' })], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 60_000 })
  await turnEnds($, clock, 'answer', STOPS_ON_IT)
  expect(compactions[0]?.instructions).toContain('the step the last turn left open')
  expect(seen.prompts).toHaveLength(1)
  expect(seen.prompts[0]).toContain('The session compacted, so a full context is no reason to stop')
})

// A turn that ends near the point with every task done or on hold, in words no phrase check knows, was seen
// stopping only because the context was full: the session compacts and is asked to carry on all the same.
const NO_TASK_LEFT: [string, MirrorTask[]][] = [
  ['every task done', [task('1', 'completed')]],
  ['every task on hold', [task('1', 'pending', { hold: 'CI' })]],
  ['no list at all', []],
]
for (const [name, tasks] of NO_TASK_LEFT)
  test(`near the point with ${name}, a turn that stops compacts, then gets the open-step prompt`, async (
    $,
    on,
  ) => {
    const { seen, clock } = world(on, tasks, { [CONFIG]: '{}' })
    const compactions = compaction(on, seen.prompts, { tokens: 96_000 })
    await turnEnds($, clock, 'answer', 'Context is at 96%, so this is a good place to stop.')
    expect(compactions.map(c => c.instructions)).toEqual([expect.stringContaining('the step the last turn left open')])
    expect(seen.prompts).toHaveLength(1)
    expect(seen.prompts[0]).toContain('a full context is no reason to stop')
  })

// The line itself counts, one step under it does not.
for (const [tokens, count] of [[90_000, 1], [89_999, 0]] as const)
  test(`with no task left, a turn that ends at ${tokens} of 100,000 compacts ${count} time(s)`, async ($, on) => {
    const { seen, clock } = world(on, [task('1', 'completed')], { [CONFIG]: '{}' })
    const compactions = compaction(on, seen.prompts, { tokens })
    await turnEnds($, clock)
    expect(compactions).toHaveLength(count)
    expect(seen.prompts).toHaveLength(count)
  })

const PAUSE_FILE = `${DATA}/usage-guard/pause.json`
const WATCH_FILE = `${DATA}/ci-watch/sess-a.json`

// A turn whose Stop event names what the engine still has in flight; answers whether the end was refused.
async function stoppedTurn($: Engine, clock: { advance: (ms: number) => Promise<unknown> }, stop: object, answer = '') {
  await $.turn.start({ turnId: 't' } as never)
  const event = { hook_event_name: 'Stop', last_assistant_message: answer, ...stop }
  const result = (await $.classic.Stop(event as never)) as { block?: string }
  await $.turn.complete({ turnId: 't', answer, durationMs: 1, isAborted: false, reason: 'answer' } as never)
  await clock.advance(5_000)
  return result.block !== undefined
}

// From a peer session: at 97% it stopped with an edit left while a shell polled a CI run, and nothing
// compacted. Past the line a coming wake no longer excuses an unheld task; a scheduled wake still does.
const SHELL = [{ id: 'b1', type: 'shell', status: 'running' }]
const POLLED_WATCH = JSON.stringify({ watches: [{ polledAt: 9e12 }] })
const PAST_LINE: [string, number, object, Record<string, string>, [boolean, number, number]][] = [
  ['past the line, a shell running', 90_000, { background_tasks: SHELL }, {}, [false, 1, 1]],
  ['past the line, a CI watch coming', 90_000, {}, { [WATCH_FILE]: POLLED_WATCH }, [false, 1, 1]],
  ['past the line, nothing coming', 90_000, {}, {}, [false, 1, 1]],
  ['under the line, a shell running', 80_000, { background_tasks: SHELL }, {}, [false, 0, 0]],
  ['under the line, nothing coming', 80_000, {}, {}, [true, 0, 1]],
  ['past the line, a scheduled wake', 90_000, { session_crons: [{ id: 'c' }] }, {}, [false, 0, 0]],
  ['past the line, a plan-limit pause', 90_000, {}, { [PAUSE_FILE]: PAUSE }, [false, 0, 0]],
]
for (const [name, tokens, stop, files, [isRefused, compacted, prompted]] of PAST_LINE)
  test(`with a task left, ${name}`, async ($, on) => {
    const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}', ...files })
    const compactions = compaction(on, seen.prompts, { tokens })
    on('classic.Stop', () => ({}) as never)
    expect(await stoppedTurn($, clock, { background_tasks: [], session_crons: [], ...stop })).toBe(isRefused)
    expect(compactions).toHaveLength(compacted)
    expect(seen.prompts).toHaveLength(prompted)
  })

// A compaction the closing reply asked for runs from half the point: under the line every wake still holds
// the prompt back, vetoed or not, since the fill is read before the compaction lowers it.
const ASKED: [string, number, object, Record<string, string>, string | undefined, number][] = [
  ['under the line, a shell running', 60_000, { background_tasks: SHELL }, {}, undefined, 0],
  ['under the line, a CI watch coming', 60_000, {}, { [WATCH_FILE]: POLLED_WATCH }, undefined, 0],
  ['under the line, a shell running, vetoed', 60_000, { background_tasks: SHELL }, {}, 'busy', 0],
  ['past the line, a shell running', 90_000, { background_tasks: SHELL }, {}, undefined, 1],
]
for (const [name, tokens, stop, files, veto, prompted] of ASKED)
  test(`an asked compaction ${name}`, async ($, on) => {
    const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}', ...files })
    const compactions = compaction(on, seen.prompts, { tokens }, { veto })
    on('classic.Stop', () => ({}) as never)
    await stoppedTurn($, clock, { background_tasks: [], session_crons: [], ...stop }, STOPS_ON_IT)
    expect(compactions).toHaveLength(1)
    expect(seen.prompts).toHaveLength(prompted)
  })

const SET_LINE: [string, number, number][] = [
  ['a line set higher', 95, 0],
  ['a line set lower', 70, 1],
  ['the line off', 0, 0],
]
for (const [name, percent, compacted] of SET_LINE)
  test(`with ${name}, a turn at 90% compacts ${compacted} time(s)`, { options: { compactAtPercent: percent } }, async (
    $,
    on,
  ) => {
    const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
    const compactions = compaction(on, seen.prompts, { tokens: 90_000 })
    await turnEnds($, clock)
    expect(compactions).toHaveLength(compacted)
    expect(seen.prompts).toHaveLength(1)
  })

// The line session-facts marks on the ctx row: where a turn's end may compact, while this mod's settings
// and auto-compaction allow one, or null.
function publishedLine(on: On): { value: unknown } {
  const published: { value: unknown } = { value: null }
  on('state.set', { plugin: 'tasks', key: 'compactLine' }, ($, e, next) => {
    published.value = e.value
    return next(e)
  })
  return published
}

type LineOptions = { compactAtPercent?: number; keepGoing?: boolean }
const PUBLISHED: [string, LineOptions, string, number | null][] = [
  ['its default', {}, '{}', 0.9],
  ['a line set lower', { compactAtPercent: 70 }, '{}', 0.7],
  ['the line off', { compactAtPercent: 0 }, '{}', null],
  ['keep-going off', { keepGoing: false }, '{}', null],
  ['auto-compaction off', {}, '{"autoCompactEnabled":false}', null],
]
for (const [name, options, config, line] of PUBLISHED)
  test(`the published compaction line with ${name}`, { options }, async ($, on) => {
    world(on, [task('1', 'in_progress')], { [CONFIG]: config })
    const published = publishedLine(on)
    await $.turn.start({ turnId: 't' } as never)
    expect(published.value).toBe(line)
  })

const SETTINGS_FILE = `${DATA}/tasks/settings.json`
const LINE_MANIFEST = JSON.stringify({ userConfig: { compactAtPercent: { type: 'number' } } })

// After a hot reload the new copy runs no session.start, so it publishes from the file, not its loaded options.
test('a copy that has not followed the settings file yet publishes the line the file sets', async ($, on) => {
  const saved = JSON.stringify({ compactAtPercent: 70 })
  world(on, [task('1', 'in_progress')], { [CONFIG]: '{}', [MANIFEST]: LINE_MANIFEST, [SETTINGS_FILE]: saved })
  const published = publishedLine(on)
  await $.turn.start({ turnId: 't' } as never)
  expect(published.value).toBe(0.7)
})

test('a tasks mod turned off mid-session takes its line off the ctx row', async ($, on) => {
  world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  const published = publishedLine(on)
  await $.turn.start({ turnId: 't' } as never)
  expect(published.value).toBe(0.9)
  await $.session.end({ reason: 'unload', sessionId: 'sess-a' } as never)
  expect(published.value).toBe(null)
})

// A hot reload leaves the replaced copy's timers running, so no timer publishes: the next turn's start does,
// before that turn's end can compact.
test('a line set in /task-list settings reaches the ctx row at the next turn, never from a timer', async (
  $,
  on,
) => {
  const { clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}', [MANIFEST]: LINE_MANIFEST })
  const published = publishedLine(on)
  await $.turn.start({ turnId: 't' } as never)
  await $.command.run({ command: 'task-list', args: 'set compactAtPercent 70' } as never)
  await clock.advance(5 * 60_000)
  expect(published.value).toBe(0.9)
  await $.turn.start({ turnId: 't2' } as never)
  expect(published.value).toBe(0.7)
})

// A wake that will come holds back only the prompt to carry on: the idle gap is still where the compaction
// cuts off no work, so the wake's turn starts in a fresh context. A pause or auto-compaction off holds both.
const NO_TASK_WAKES: [string, Record<string, string>, unknown[], number][] = [
  ['a CI watch is coming', { [CONFIG]: '{}', [WATCH_FILE]: JSON.stringify({ watches: [{ polledAt: 9e12 }] }) }, [], 1],
  ['background work will wake the session', { [CONFIG]: '{}' }, [{ id: 'b1', type: 'shell', status: 'running' }], 1],
  ['a plan-limit pause holds the session', { [CONFIG]: '{}', [PAUSE_FILE]: PAUSE }, [], 0],
  ['auto-compaction is off', { [CONFIG]: '{"autoCompactEnabled":false}' }, [], 0],
]
for (const [name, files, inFlight, count] of NO_TASK_WAKES)
  test(`with no task left past the line, ${count} compaction(s) and no prompt when ${name}`, async ($, on) => {
    const { seen, clock } = world(on, [task('1', 'completed')], files)
    const compactions = compaction(on, seen.prompts, { tokens: 96_000 })
    on('classic.Stop', () => ({}) as never)
    await $.turn.start({ turnId: 't' } as never)
    await $.classic.Stop({ hook_event_name: 'Stop', background_tasks: inFlight, session_crons: [] } as never)
    await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
    await clock.advance(5_000)
    expect(compactions).toHaveLength(count)
    expect(seen.prompts).toEqual([])
  })

// A CI wake sent while the compaction runs reads as settled afterwards; it still came, so no prompt follows.
test('with no task left, a CI watch that settles during the compaction still holds the prompt back', async (
  $,
  on,
) => {
  const files = { [CONFIG]: '{}', [WATCH_FILE]: JSON.stringify({ watches: [{ polledAt: 9e12 }] }) }
  const { seen, clock } = world(on, [task('1', 'completed')], files)
  const settle = async () => {
    seen.files.set(WATCH_FILE, JSON.stringify({ watches: [{ polledAt: 9e12, outcome: 'pass' }] }))
  }
  const compactions = compaction(on, seen.prompts, { tokens: 96_000 }, { meanwhile: settle })
  on('classic.Stop', () => ({}) as never)
  await $.turn.start({ turnId: 't' } as never)
  await $.classic.Stop({ hook_event_name: 'Stop', background_tasks: [], session_crons: [] } as never)
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
  await clock.advance(5_000)
  expect(compactions).toHaveLength(1)
  expect(seen.prompts).toEqual([])
})

// A context still past the line after the compaction (a lowered compaction point, a large fixed context) must
// not loop: the turn the mod's own prompt starts ends past the line too, and waits for the person or the list.
test('with no task left, a context that stays past the line compacts once until the person writes', async (
  $,
  on,
) => {
  const { seen, clock } = world(on, [task('1', 'completed')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 96_000 })
  for (let turn = 0; turn < 4; turn++) await turnEnds($, clock)
  expect(compactions).toHaveLength(1)
  expect(seen.prompts).toHaveLength(1)
  await $.prompt.submit({ text: 'go on', origin: { kind: 'composer' } } as never)
  await turnEnds($, clock)
  expect(compactions).toHaveLength(2)
})

// The same holds when the first compaction was the one a reply asked for: one record covers every path.
test('with no task left, a compaction a reply asked for is the one before the person writes', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'pending', { hold: 'CI' })], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 96_000 })
  await turnEnds($, clock, 'answer', STOPS_ON_IT)
  for (let turn = 0; turn < 3; turn++) await turnEnds($, clock)
  expect(compactions).toHaveLength(1)
  expect(seen.prompts).toHaveLength(1)
})

// A veto is not retried by the turns that follow on their own; a change to the list allows one more try.
test('with no task left, a vetoed compaction waits for a change to the list', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'completed')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 96_000 }, { veto: 'busy' })
  for (let turn = 0; turn < 3; turn++) await turnEnds($, clock)
  expect(compactions).toHaveLength(1)
  await $.tool.call({ tool: 'TaskCreate', subject: 'next', description: 'next' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'completed' } as never)
  await turnEnds($, clock)
  expect(compactions).toHaveLength(2)
  expect(seen.prompts).toEqual([])
})

// The asked compaction reads everything again after it too: a prompt of the person's meanwhile is the next turn.
test('a prompt the person sends while an asked compaction runs gets no open-step prompt after it', async (
  $,
  on,
) => {
  const { seen, clock } = world(on, [task('1', 'pending', { hold: 'CI' })], { [CONFIG]: '{}' })
  const typed = () => $.prompt.submit({ text: 'wait', origin: { kind: 'composer' } } as never)
  compaction(on, seen.prompts, { tokens: 60_000 }, { meanwhile: typed })
  await turnEnds($, clock, 'answer', STOPS_ON_IT)
  expect(seen.prompts).toEqual(['wait'])
})

// The Stop sees the reply before any refusal: a turn that stops on the compaction ends as it asked when the
// compaction will follow, and is refused as before when it will not (here, under half the point).
for (const [tokens, isRefused, compactions] of [[60_000, false, 1], [40_000, true, 0]] as const)
  test(`a reply that stops on the compaction at ${tokens / 1000}% of the point: refused ${isRefused}`, async (
    $,
    on,
  ) => {
    const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
    const ran = compaction(on, seen.prompts, { tokens })
    on('classic.Stop', () => ({}) as never)
    await $.turn.start({ turnId: 't' } as never)
    const stop = { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: STOPS_ON_IT }
    const result = (await $.classic.Stop(stop as never)) as { block?: string }
    expect(result.block !== undefined).toBe(isRefused)
    const end = { turnId: 't', answer: STOPS_ON_IT, durationMs: 1, isAborted: false, reason: 'answer' }
    await $.turn.complete(end as never)
    await clock.advance(5_000)
    expect(ran).toHaveLength(compactions)
  })

// The latest reply decides: a turn whose last reply says nothing of the compaction asks for none.
test('an earlier stop that read the phrase does not carry to a turn ending on another reply', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const ran = compaction(on, seen.prompts, { tokens: 60_000 })
  on('classic.Stop', () => ({}) as never)
  await $.turn.start({ turnId: 't' } as never)
  const stop = (reply: string, isRepeat: boolean) =>
    $.classic.Stop({ hook_event_name: 'Stop', stop_hook_active: isRepeat, last_assistant_message: reply } as never)
  await stop(STOPS_ON_IT, false)
  await stop('Done.', true)
  const end = { turnId: 't', answer: 'Done.', durationMs: 1, isAborted: false, reason: 'answer' }
  await $.turn.complete(end as never)
  await clock.advance(5_000)
  expect(ran).toEqual([])
})

// Only a compaction that happened is announced: after a veto, with every task on hold, nothing is prompted.
test('a vetoed asked compaction sends no open-step prompt', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'pending', { hold: 'CI' })], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 60_000 }, { veto: 'busy' })
  await turnEnds($, clock, 'answer', STOPS_ON_IT)
  expect(compactions).toHaveLength(1)
  expect(seen.prompts).toEqual([])
})

// A turn whose end a hook beneath blocked goes on: its reply was not the last, so it asks for nothing.
test('a reply at a Stop that a hook beneath blocks asks for no compaction', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 60_000 })
  on('classic.Stop', () => ({ block: 'a check of the person\'s own' }) as never)
  await $.turn.start({ turnId: 't' } as never)
  const stop = { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: STOPS_ON_IT }
  await $.classic.Stop(stop as never)
  const end = { turnId: 't', answer: 'All checks pass.', durationMs: 1, isAborted: false, reason: 'answer' }
  await $.turn.complete(end as never)
  await clock.advance(5_000)
  expect(compactions).toEqual([])
  expect(seen.prompts).toHaveLength(1)
})

// The look belongs to the turn that armed it: a turn that starts inside the delay takes over.
test('a turn that starts before the asked look runs leaves nothing for that look to do', async ($, on) => {
  const { seen, clock } = world(on, [task('1', 'in_progress')], { [CONFIG]: '{}' })
  const compactions = compaction(on, seen.prompts, { tokens: 60_000 })
  await $.turn.start({ turnId: 't' } as never)
  const end = { turnId: 't', answer: STOPS_ON_IT, durationMs: 1, isAborted: false, reason: 'answer' }
  await $.turn.complete(end as never)
  await $.turn.start({ turnId: 't2' } as never)
  await clock.advance(5_000)
  expect(compactions).toEqual([])
  expect(seen.prompts).toEqual([])
})
