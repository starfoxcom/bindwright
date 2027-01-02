import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import type { Growth, Shown } from '../hooks/freshstart'
import { dueLevels, isBreak, lengthParts, NOTHING_SHOWN, noticeText, parseFreshStart } from '../hooks/freshstart'

const MB = 1024 * 1024
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 17, 0, 0)

const grown = (compactions: number, mb: number): Growth => ({ bytes: mb * MB, offset: mb * MB, compactions })

const LEVEL_CASES: { name: string; growth: Growth; shown?: Shown; due?: Shown }[] = [
  { name: 'a fresh session', growth: grown(0, 0) },
  { name: 'one compaction short of the first level', growth: grown(9, 249) },
  { name: 'the first compaction level', growth: grown(10, 0), due: { compactions: 10, sizeMb: 0 } },
  { name: 'one past it', growth: grown(11, 0), due: { compactions: 10, sizeMb: 0 } },
  { name: 'the first size level', growth: grown(0, 250), due: { compactions: 0, sizeMb: 250 } },
  { name: 'a level already shown', growth: grown(19, 499), shown: { compactions: 10, sizeMb: 250 } },
  {
    name: 'the next level of one kind keeps the other',
    growth: grown(20, 300),
    shown: { compactions: 10, sizeMb: 250 },
    due: { compactions: 20, sizeMb: 250 },
  },
  { name: 'several levels at once mark the highest', growth: grown(132, 1306), due: { compactions: 80, sizeMb: 1000 } },
  { name: 'past the last level, once shown', growth: grown(400, 5000), shown: { compactions: 160, sizeMb: 2000 } },
]

for (const { name, growth, shown, due } of LEVEL_CASES) {
  test(`dueLevels: ${name}`, () => {
    expect(dueLevels(growth, shown ?? NOTHING_SHOWN)).toEqual(due)
  })
}

const watching = JSON.stringify({ watches: [{ repo: 'o/r', number: 7 }], isTurnRunning: false })
const noWatch = JSON.stringify({ watches: [], isTurnRunning: false })
// The turn now ending began at TURN; the tasks file keeps the turn it was last saved in, which can be stale.
const TURN = NOW - 60_000
const tasks = (rows: object[]) => JSON.stringify({ turn: 5, tasks: rows })
const doneAt = (at: number) => ({ status: 'completed', doneTurn: 5, doneAt: at })
const doing = { status: 'in_progress' }
const working = tasks([doneAt(TURN - 1), doing])
const justDone = tasks([doneAt(TURN), doing])
const allDone = tasks([doneAt(TURN - 1), { status: 'pending' }])
const held = tasks([doneAt(TURN - 1), { ...doing, hold: 'waits on a review' }])
const deleted = tasks([doneAt(TURN - 1), { ...doing, droppedAt: TURN - 5 }])

type BreakCase = {
  name: string
  ciWatch: string
  runs?: string
  tasks: string
  turnStartedAt?: number
  isBreak: boolean
}

const BREAK_CASES: BreakCase[] = [
  { name: 'neither mod installed', ciWatch: '', tasks: '', isBreak: true },
  { name: 'a PR in flight', ciWatch: watching, tasks: allDone, isBreak: false },
  { name: 'a workflow run in flight', ciWatch: noWatch, runs: JSON.stringify({ workflowRuns: [{ startedAt: TURN }] }),
    tasks: allDone, isBreak: false },
  { name: 'every workflow run done', ciWatch: noWatch, runs: JSON.stringify({ workflowRuns: [] }), tasks: allDone,
    isBreak: true },
  { name: 'a task in progress', ciWatch: noWatch, tasks: working, turnStartedAt: TURN, isBreak: false },
  { name: 'a task finished as the turn began', ciWatch: noWatch, tasks: justDone, turnStartedAt: TURN, isBreak: true },
  { name: 'a task finished in an earlier turn of the same saved list', ciWatch: noWatch, tasks: justDone,
    turnStartedAt: TURN + 1, isBreak: false },
  { name: 'a task finished, the turn start unknown', ciWatch: noWatch, tasks: justDone, isBreak: false },
  { name: 'nothing in progress', ciWatch: noWatch, tasks: allDone, isBreak: true },
  { name: 'the task in progress is on hold', ciWatch: noWatch, tasks: held, turnStartedAt: TURN, isBreak: true },
  { name: 'the task in progress was deleted', ciWatch: noWatch, tasks: deleted, turnStartedAt: TURN, isBreak: true },
  { name: 'an unreadable file counts as nothing in flight', ciWatch: '{"watch', tasks: 'x', isBreak: true },
]

for (const c of BREAK_CASES) {
  test(`isBreak: ${c.name}`, () => {
    expect(isBreak(c.ciWatch, c.runs ?? '', c.tasks, c.turnStartedAt)).toBe(c.isBreak)
  })
}

test('noticeText names the compactions, the days and the size', () => {
  const growth = { ...grown(20, 412), firstAt: NOW - 9 * DAY - 1 }
  const opening = /^This session has compacted 20 times over 9 days, and its transcript is 412 MB\. /
  expect(noticeText(growth, NOW)).toMatch(opening)
  expect(noticeText({ ...grown(1, 1306), firstAt: NOW - DAY / 2 }, NOW)).toMatch(/compacted once, and .* is 1\.3 GB\./)
  expect(noticeText(grown(10, 0), NOW)).toMatch(/Closing stays your call\.$/)
})

test('parseFreshStart reads back what is saved and refuses anything else', () => {
  const saved = { growth: { ...grown(10, 1), firstAt: NOW }, shown: { compactions: 10, sizeMb: 0 } }
  expect(parseFreshStart(JSON.stringify(saved))).toEqual(saved)
  expect(parseFreshStart(JSON.stringify({ growth: saved.growth }))).toBeUndefined()
  expect(parseFreshStart('not json')).toBeUndefined()
})

const DATA = 'C:/Users/me/.claude/mods-data'
const PROPS = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
const STOP = { transcript_path: 'C:/t/s1.jsonl', stop_hook_active: false } as never

// A session whose growth reader answers with `growth`, and whose ci-watch and tasks files are `files`.
// `version` is the Claude Code release the session reports; `null` for a build that cannot say.
function world(on: On, version: string | null = '2.1.330') {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  // `whileReading` runs while the growth reader runs, as a /clear typed at the turn's end does.
  const growth = { now: grown(0, 1) as Growth, whileReading: undefined as (() => Promise<void>) | undefined }
  const session = { id: 's1' }
  const reads: string[][] = []
  on('process.run', async ($, e) => {
    const isGrowth = String(e.argv[1]).endsWith('growth.cjs')
    if (isGrowth) reads.push(e.argv.slice(2))
    if (isGrowth) await growth.whileReading?.()
    const isSweep = String(e.argv[1]).endsWith('sweep.cjs')
    const stdout = isGrowth ? JSON.stringify(growth.now) : isSweep ? '' : '420 America/Phoenix\n'
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1_000, window: 500_000 }, rateLimits: [] } }))
  on('settings.read', () => ({ value: { pluginConfigs: {} } }) as never)
  const files = new Map<string, string>()
  on('session.id', () => ({ value: session.id }))
  on('session.version', () => {
    if (version === null) throw new TypeError('$.session.version is not a function')
    return { value: { version, base: version, builtAt: '2026-11-01T00:00:00Z' } } as never
  })
  on('fs.read', ($, e) => {
    const text = files.get(e.path.replaceAll('\\', '/'))
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', ($, e) => {
    files.set(e.path.replaceAll('\\', '/'), e.text)
    return { value: undefined }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  on('classic.Stop', () => ({}) as never)
  on('ui.render', () => ({ type: 'Box', children: [] }) as never)
  return { clock, growth, files, reads, session }
}

const FRESH = `${DATA}/session-facts/s1.fresh.json`

declare function setTimeout(callback: () => void, ms: number): unknown

/** A short real wait: room for other work to go ahead (a bound, never what a test waits on to pass). */
function moment(ms = 10): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// The check runs in the background so it never holds up the turn's end: wait until its reading is saved.
async function stop($: Engine, files: Map<string, string>): Promise<void> {
  const before = files.get(FRESH)
  await $.classic.Stop(STOP)
  for (let tries = 0; tries < 200 && files.get(FRESH) === before; tries++) await moment()
}

async function band($: Engine, surface: 'terminal' | 'desktop') {
  return $.ui.mount({ plugin: 'session-facts', surface, component: 'AbovePrompt', props: PROPS })
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: a level crossed mid-work waits for a break, shows once, stays until dismissed`, async ($, on) => {
    const { clock, growth, files, reads } = world(on)
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
    await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
    files.set(`${DATA}/tasks/s1.json`, working)
    growth.now = { ...grown(10, 30), firstAt: NOW - 2 * DAY }
    await stop($, files)
    const ui = await band($, surface)
    expect(await ui.find({ key: 'session-facts-fresh-dismiss' })).toBeUndefined()

    // The next reading picks up where the last one stopped; a task finished in this turn makes a break.
    await clock.advance(60_000)
    await $.turn.start({ turnId: 't2', prompt: 'work' } as never)
    files.set(`${DATA}/tasks/s1.json`, tasks([doneAt(NOW + 60_000), doing]))
    growth.now = { ...grown(11, 31), firstAt: NOW - 2 * DAY }
    await stop($, files)
    expect(reads.at(-1)).toEqual(['C:/t/s1.jsonl', String(30 * MB), '10'])
    const text = /compacted 11 times over 2 days, and its transcript is 31 MB/
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
    expect(await ui.findAll({ key: 'session-facts-fresh-dismiss' })).toHaveLength(1)
    // On the band, the card draws under every row, on the left edge.
    const other = { plugin: 'usage-guard', tree: { type: 'Box', props: { key: 'other-row' }, children: [] } }
    const list = await $.ui.mount({
      plugin: 'session-facts',
      surface,
      component: 'AbovePromptList',
      props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100, rows: [other] } as never,
    })
    const keys = (await list.findAll({ type: 'Box' })).map(found => found.key)
    expect(keys.indexOf('other-row')).toBeGreaterThanOrEqual(0)
    expect(keys.indexOf('session-facts-fresh')).toBeGreaterThan(keys.indexOf('other-row'))
    await list.unmount()

    await ui.press({ key: 'session-facts-fresh-dismiss' })
    expect(await ui.find({ key: 'session-facts-fresh-dismiss' })).toBeUndefined()
    growth.now = { ...grown(19, 32), firstAt: NOW - 2 * DAY }
    await stop($, files)
    expect(await ui.find({ key: 'session-facts-fresh-dismiss' })).toBeUndefined()
  })
}

// Before 2.1.330, or with no version, the card stays in the mod's own row.
for (const surface of ['terminal', 'desktop'] as const) {
  for (const [name, version] of [['before 2.1.330', '2.1.329'], ['with no version', null]] as const) {
    test(`${surface}: ${name} the fresh-session card draws once, in the row`, async ($, on) => {
      const { clock, growth, files } = world(on, version)
      await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
      await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
      await clock.advance(60_000)
      files.set(`${DATA}/tasks/s1.json`, tasks([doneAt(NOW + 60_000), doing]))
      growth.now = { ...grown(11, 31), firstAt: NOW - 2 * DAY }
      await stop($, files)
      const dismiss = { key: 'session-facts-fresh-dismiss' }
      expect(await (await band($, surface)).findAll(dismiss)).toHaveLength(1)
      const props = { ...(PROPS as object), rows: [] } as never
      const list = await $.ui.mount({ plugin: 'session-facts', surface, component: 'AbovePromptList', props })
      expect(await list.findAll(dismiss)).toHaveLength(0)
    })
  }
}

test('a /clear takes the old session\'s card down', async ($, on) => {
  const { clock, growth, files } = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  await clock.advance(60_000)
  files.set(`${DATA}/tasks/s1.json`, tasks([doneAt(NOW + 60_000), doing]))
  growth.now = { ...grown(11, 31), firstAt: NOW - 2 * DAY }
  await stop($, files)
  const ui = await band($, 'terminal')
  const dismiss = { key: 'session-facts-fresh-dismiss' }
  expect(await ui.findAll(dismiss)).toHaveLength(1)
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  expect(await ui.find(dismiss)).toBeUndefined()
})

// A /clear while the reader runs: the session ends (its id still current while the end hooks run), then
// the id moves on. Either way the card stays off the new session and its level stays due for the old one.
for (const [name, isIdMoved] of [['the session ended', false], ['the id moved on', true]] as const) {
  test(`a /clear while the reader runs, ${name}: no card, the level still due`, async ($, on) => {
    const { clock, growth, files, session } = world(on)
    on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
    await clock.advance(60_000)
    files.set(`${DATA}/tasks/s1.json`, tasks([doneAt(NOW + 60_000), doing]))
    growth.now = { ...grown(11, 31), firstAt: NOW - 2 * DAY }
    growth.whileReading = async () => {
      await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
      if (isIdMoved) session.id = 's2'
    }
    await stop($, files)
    session.id = 's2'
    const shown = await band($, 'terminal')
    expect(await shown.find({ key: 'session-facts-fresh-dismiss' })).toBeUndefined()
    expect(await shown.find({ type: 'Text', text: '11 compactions' })).toBeUndefined()
    expect(parseFreshStart(files.get(FRESH) ?? '')?.shown).toEqual(NOTHING_SHOWN)
  })
}

test('a prompt queued mid-turn leaves the turn start: a task done the turn before is no break', async ($, on) => {
  const { clock, growth, files } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ turnId: 'a', prompt: 'work' } as never)
  // The person types a follow-up while turn A runs; then task X finishes in turn A.
  await clock.advance(10_000)
  await $.prompt.submit({ text: 'and then this' } as never)
  await clock.advance(10_000)
  files.set(`${DATA}/tasks/s1.json`, tasks([doneAt(NOW + 20_000), doing]))
  // The queued prompt starts turn B, where task Y stays in progress and nothing finishes.
  await clock.advance(10_000)
  await $.turn.start({ turnId: 'b', prompt: 'work' } as never)
  growth.now = grown(10, 30)
  await stop($, files)
  const ui = await band($, 'terminal')
  expect(await ui.find({ key: 'session-facts-fresh-dismiss' })).toBeUndefined()
})

const said = (growth: Growth) => lengthParts(growth, NOW).map(part => [part.text, part.color])

test('the session line names the figures, each in the tone of its own level, and what they add up to', () => {
  expect(said({ ...grown(1, 3), firstAt: NOW - DAY / 2 })).toEqual([
    ['1 compaction', undefined],
    ['3 MB transcript', undefined],
    ['short', undefined],
  ])
  expect(said({ ...grown(9, 100), firstAt: NOW - DAY })).toEqual([
    ['9 compactions', undefined],
    ['100 MB transcript', 'yellow'],
    ['1 day', undefined],
    ['long', 'yellow'],
  ])
  expect(said({ ...grown(72, 789), firstAt: NOW - 4 * DAY })).toEqual([
    ['72 compactions', 'red'],
    ['789 MB transcript', 'red'],
    ['4 days', undefined],
    ['extremely long, a fresh session helps', 'red'],
  ])
})

test('the session line has a word for every length, by whichever figure is further along', () => {
  const word = (compactions: number, mb: number) => lengthParts(grown(compactions, mb), NOW).at(-1)?.text
  const fresh = ', a fresh session helps'
  const calm = ['short', 'average', 'long', 'very long']
  const words = [...calm, `extremely long${fresh}`, `massive${fresh}`, `titanic${fresh}`]
  expect([0, 3, 10, 20, 40, 80, 160].map(compactions => word(compactions, 0))).toEqual(words)
  expect([2, 9, 19, 39, 79, 159].map(compactions => word(compactions, 0))).toEqual(words.slice(0, -1))
  expect([29, 30, 100, 200, 400, 800, 1600].map(mb => word(0, mb))).toEqual(words)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the session line shows from the first reading and goes with the session`, async ($, on) => {
    const { growth, files, session } = world(on)
    on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
    const figure = async (text: string) => (await band($, surface)).find({ type: 'Text', text })
    expect(await figure('2 compactions')).toBeUndefined()
    await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
    files.set(`${DATA}/tasks/s1.json`, working)
    growth.now = grown(2, 30)
    await stop($, files)
    expect(await figure('2 compactions')).toBeDefined()
    expect(await figure('30 MB transcript')).toBeDefined()

    // A /clear ends the session, then moves the id, with no session.start: the new session's line waits for
    // its own first reading.
    await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
    session.id = 's2'
    expect(await figure('2 compactions')).toBeUndefined()
    await $.prompt.submit({ text: 'new work' } as never)
    expect(await figure('2 compactions')).toBeUndefined()
  })
}

test('a resume that moves the id after the start shows the resumed session\'s saved length', async ($, on) => {
  const { clock, files, session } = world(on)
  files.set(FRESH, JSON.stringify({ growth: grown(72, 789), shown: { compactions: 40, sizeMb: 500 } }))
  session.id = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  const figure = async () => (await band($, 'terminal')).find({ type: 'Text', text: '72 compactions' })
  expect(await figure()).toBeUndefined()
  session.id = 's1'
  await clock.advance(60_000)
  expect(await figure()).toBeDefined()
})

test('a reopened session shows its last saved length before any turn, in the phone text too', async ($, on) => {
  const { files } = world(on)
  files.set(FRESH, JSON.stringify({ growth: grown(72, 789), shown: { compactions: 40, sizeMb: 500 } }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  expect(await (await band($, 'terminal')).find({ type: 'Text', text: '72 compactions' })).toBeDefined()
  const answer = (await $.command.run({ command: 'session-facts', args: 'phone' } as never)) as { text: string }
  expect(answer.text).toContain(
    '\n🟥 72 compactions · 789 MB transcript · extremely long, a fresh session helps\n',
  )
})
