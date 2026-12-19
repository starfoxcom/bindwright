import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import {
  GIB,
  FRESH_FOR_MS,
  isStale,
  MEASURE_EVERY_MS,
  shownReading,
  NO_READING_TEXT,
  NO_ROOT_TEXT,
  parseSweep,
  readingText,
  readReading,
  rowView,
} from '../hooks/reading'
import type { TempReading } from '../types'

// The row and the command over a faked sweep script: each run answers the state the test holds, and a
// clean frees the freeable bytes. The mod's own store is faked too, so readings are shared in memory.
const NOW = Date.UTC(2026, 11, 10, 9, 0, 0)
const WARN = 20 * GIB
const ROOT = 'C:/Users/me/AppData/Local/Temp/claude'
const SHOWN: TempReading = { at: NOW, root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB }
const ROW_TEXT = /^🗑 temp 30\.0 GB · 9\.1 GB can be freed$/
const SESSION = '0f8c2b3a-1d4e-4f5a-9b6c-7d8e9f0a1b2c'
// The id the session takes after /clear.
const CLEARED = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d'
// The manifest's fields, so a saved value is kept only when it is declared.
const FIELDS = { idleDays: { type: 'number' }, warnGB: { type: 'number' } }

test('the row shows only at or past the warning size, with the root and a reading', () => {
  const cases: [name: string, reading: TempReading | null, text: string | null][] = [
    ['no reading yet', null, null],
    ['no temp root', { ...SHOWN, root: null }, null],
    ['under the warning', { ...SHOWN, totalBytes: 20 * GIB - 1 }, null],
    ['exactly at the warning', { ...SHOWN, totalBytes: WARN }, '🗑 temp 20.0 GB · 9.1 GB can be freed'],
    ['past the warning', SHOWN, '🗑 temp 30.0 GB · 9.1 GB can be freed'],
  ]
  for (const [name, reading, text] of cases) {
    expect([name, rowView(reading, WARN, false)?.text ?? null]).toEqual([name, text])
  }
})

test('with no warning size the row shows at any size, in MB below 1 GB', () => {
  const MIB = 1024 ** 2
  const cases: [name: string, reading: TempReading, text: string][] = [
    ['an empty temp space', { ...SHOWN, totalBytes: 0, freeableBytes: 0 }, '🗑 temp 0 MB'],
    ['a few MB', { ...SHOWN, totalBytes: 12.4 * MIB, freeableBytes: 3.6 * MIB }, '🗑 temp 12 MB · 4 MB can be freed'],
    ['one step under 1 GB', { ...SHOWN, totalBytes: GIB - 1, freeableBytes: 0 }, '🗑 temp 1024 MB'],
    ['exactly 1 GB', { ...SHOWN, totalBytes: GIB, freeableBytes: 0 }, '🗑 temp 1.0 GB'],
  ]
  for (const [name, reading, text] of cases) {
    expect([name, rowView(reading, 0, false)?.text ?? null]).toEqual([name, text])
  }
})

test('the row has its clean button only when something can be freed and no clean runs', () => {
  const cases: [name: string, reading: TempReading, isCleaning: boolean, view: unknown][] = [
    ['freeable, idle', SHOWN, false, { text: '🗑 temp 30.0 GB · 9.1 GB can be freed', canClean: true }],
    ['nothing freeable', { ...SHOWN, freeableBytes: 0 }, false, { text: '🗑 temp 30.0 GB', canClean: false }],
    ['a clean running', SHOWN, true, { text: '🗑 temp 30.0 GB · cleaning…', canClean: false }],
  ]
  for (const [name, reading, isCleaning, view] of cases) {
    expect([name, rowView(reading, WARN, isCleaning)]).toEqual([name, view])
  }
})

test('the command text: the reading, the no-root notice, or that none is known yet', () => {
  expect(readingText(null)).toBe(NO_READING_TEXT)
  expect(readingText({ ...SHOWN, root: null })).toBe(NO_ROOT_TEXT)
  expect(readingText(SHOWN)).toBe('temp 30.0 GB · 9.1 GB can be freed')
  expect(readingText({ ...SHOWN, freeableBytes: 0 })).toBe('temp 30.0 GB')
})

test('the sweep line parses, after any earlier output, and anything else is no reading', () => {
  const line = '{"root":null,"totalBytes":0,"freeableBytes":0,"freedBytes":0}'
  expect(parseSweep(`${line}\r\n`)).toEqual({ root: null, totalBytes: 0, freeableBytes: 0 })
  expect(parseSweep(`warning\n${line}\n`)).toEqual({ root: null, totalBytes: 0, freeableBytes: 0 })
  expect(parseSweep('')).toBeUndefined()
  expect(parseSweep('{"root":5,"totalBytes":1,"freeableBytes":0}')).toBeUndefined()
  expect(parseSweep('{"root":"x","totalBytes":"1","freeableBytes":0}')).toBeUndefined()
})

test('a stored reading is kept only when its fields have the right types', () => {
  expect(readReading(SHOWN)).toEqual(SHOWN)
  expect(readReading({ ...SHOWN, at: 'today' })).toBeUndefined()
  expect(readReading({ ...SHOWN, totalBytes: null })).toBeUndefined()
  expect(readReading(undefined)).toBeUndefined()
})

test('a reading with the temp folder wins, then the newer, this session keeping its own on a tie', () => {
  const older = { ...SHOWN, at: NOW - 1, totalBytes: 1 }
  const ownTie = { ...SHOWN, totalBytes: 2 }
  const newerNoRoot = { ...SHOWN, at: NOW + 1, root: null }
  expect(shownReading(older, SHOWN)).toBe(SHOWN)
  expect(shownReading(SHOWN, older)).toBe(SHOWN)
  expect(shownReading(SHOWN, ownTie)).toBe(ownTie)
  expect(shownReading(older, newerNoRoot)).toBe(older)
  expect(shownReading(newerNoRoot, older)).toBe(older)
  expect(shownReading(undefined, undefined)).toBeUndefined()
})

test('the timer measures unless a reading or a failed measure is under 20 minutes old', () => {
  const old = { ...SHOWN, at: NOW - FRESH_FOR_MS }
  expect(isStale(undefined, NOW)).toBe(true)
  expect(isStale({ ...SHOWN, at: NOW - FRESH_FOR_MS + 1 }, NOW)).toBe(false)
  expect(isStale(old, NOW)).toBe(true)
  expect(isStale(old, NOW, NOW - FRESH_FOR_MS + 1)).toBe(false)
  expect(isStale(undefined, NOW, NOW - FRESH_FOR_MS)).toBe(true)
  expect(isStale({ ...SHOWN, at: NOW - MEASURE_EVERY_MS + 5 * 60_000 }, NOW)).toBe(true)
})

type Sweep = { root: string | null; totalBytes: number; freeableBytes: number }

// `state` is what the sweep script reports: a clean frees the freeable bytes, and `exitCode` 1 fails.
// `saved` is the settings file's content, when the test has one; `flags.isSessionIdBroken` makes the
// session id unreadable, so a run fails before its end, and `flags.sessionId` is the id the session has.
// `runs` holds each run's mode, and `ids` the session id it ran for.
function machine(on: On, state: Sweep, exitCode = 0, saved?: Record<string, unknown>) {
  const runs: string[] = []
  const ids: string[] = []
  const idleDays: string[] = []
  const flags = { isSessionIdBroken: false, runMs: 0, sessionId: SESSION }
  const store = new Map<string, unknown>()
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  on('store.get', (_$, e) => ({ value: store.get(e.key) }))
  on('store.set', (_$, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.id', () => {
    if (flags.isSessionIdBroken) throw new Error('no session id')
    return { value: flags.sessionId }
  })
  on('fs.read', ($, e) => {
    const path = String(e.path).replace(/\\/g, '/')
    if (path.endsWith('plugin.json')) return { value: JSON.stringify({ userConfig: FIELDS }) }
    if (saved && path.endsWith('mods-data/temp-sweep/settings.json')) return { value: JSON.stringify(saved) }
    throw new Error('no such file')
  })
  on('process.run', async ($, e) => {
    const argv = [...e.argv]
    if (argv[0] !== 'node') return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
    runs.push(String(argv[2]))
    ids.push(String(argv[3]))
    idleDays.push(String(argv[5]))
    if (flags.runMs) await clock.sleep(flags.runMs)
    const reported = JSON.stringify({ ...state, freedBytes: 0 })
    if (argv[2] === 'clean') {
      state.totalBytes -= state.freeableBytes
      state.freeableBytes = 0
    }
    return { value: { exitCode, stdout: `${reported}\n`, stderr: '' } } as never
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('turn.start', () => ({ turnId: 'turn-1' }) as never)
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  on('ui.render', () => ({ type: 'Box', props: { key: 'beneath' }, children: [] }) as never)
  return { runs, ids, idleDays, flags, clock, store }
}

const PROPS = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never

async function startWith($: Engine, on: On, state: Sweep, exitCode = 0, saved?: Record<string, unknown>) {
  const made = machine(on, state, exitCode, saved)
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  // The first clean runs in the background: it lands moments later.
  await made.clock.advance(1_000)
  return made
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the row shows the reading and a clean button on ${surface}`, async ($, on) => {
    await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
    const ui = await $.ui.mount({ plugin: 'temp-sweep', surface, component: 'AbovePrompt', props: PROPS })
    expect(await ui.find({ key: 'temp-sweep-row' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: ROW_TEXT })).toBeDefined()
    expect(await ui.find({ key: 'temp-sweep-clean' })).toBeDefined()
  })
}

test('the row shows a small temp space by default', async ($, on) => {
  await startWith($, on, { root: ROOT, totalBytes: 12 * 1024 ** 2, freeableBytes: 0 })
  const small = await $.ui.mount({ plugin: 'temp-sweep', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(await small.find({ type: 'Text', text: /🗑 temp 12 MB/ })).toBeDefined()
  expect(await small.find({ key: 'beneath' })).toBeDefined()
})

test('a saved warning size hides the row under it', async ($, on) => {
  await startWith($, on, { root: ROOT, totalBytes: 19 * GIB, freeableBytes: 0 }, 0, { warnGB: 20 })
  const ui = await $.ui.mount({ plugin: 'temp-sweep', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(await ui.find({ key: 'temp-sweep-row' })).toBeUndefined()
})

test('the row is hidden when the sweep finds no temp root', async ($, on) => {
  await startWith($, on, { root: null, totalBytes: 0, freeableBytes: 0 })
  const ui = await $.ui.mount({ plugin: 'temp-sweep', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(await ui.find({ key: 'temp-sweep-row' })).toBeUndefined()
})

test('the row has no button when nothing can be freed', async ($, on) => {
  await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 0 })
  const ui = await $.ui.mount({ plugin: 'temp-sweep', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(await ui.find({ type: 'Text', text: '🗑 temp 30.0 GB' })).toBeDefined()
  expect(await ui.find({ key: 'temp-sweep-clean' })).toBeUndefined()
})

test('clean now runs a clean, then the row shows the new reading', async ($, on) => {
  const seen = await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
  const ui = await $.ui.mount({ plugin: 'temp-sweep', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  await ui.press({ key: 'temp-sweep-clean' })
  await seen.clock.advance(1_000)
  await ui.redraw()
  expect(seen.runs).toContain('clean')
  expect(await ui.find({ type: 'Text', text: /^🗑 temp 20\.9 GB$/ })).toBeDefined()
  expect(await ui.find({ key: 'temp-sweep-clean' })).toBeUndefined()
})

test('the command answers the last reading as text, the help for an unknown word', async ($, on) => {
  await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
  const run = async (args: string) =>
    ((await $.command.run({ command: 'temp-sweep', args } as never)) as { text: string }).text
  expect(await run('')).toBe('temp 30.0 GB · 9.1 GB can be freed')
  expect(await run('phone')).toBe('temp 30.0 GB · 9.1 GB can be freed')
  expect(await run('nope')).toContain('/temp-sweep help')
})

test('a failed sweep leaves no reading, so the command says so', async ($, on) => {
  await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB }, 1)
  const text = await $.command.run({ command: 'temp-sweep', args: '' } as never)
  expect((text as { text: string }).text).toBe(NO_READING_TEXT)
})

test('a start with no session.start passes the saved idle days to its first clean', async ($, on) => {
  const made = machine(on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB }, 0, { idleDays: 9 })
  await $.turn.start({ turnId: 'turn-1' } as never)
  await made.clock.advance(1_000)
  expect(made.idleDays).toEqual(['9'])
})

test('a clean whose run throws before its end leaves the row showing its reading, not cleaning', async ($, on) => {
  const made = await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
  const ui = await $.ui.mount({ plugin: 'temp-sweep', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  made.flags.isSessionIdBroken = true
  await ui.press({ key: 'temp-sweep-clean' })
  await made.clock.advance(1_000)
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: ROW_TEXT })).toBeDefined()
  expect(await ui.find({ key: 'temp-sweep-clean' })).toBeDefined()
})

test('a start-up clean that finds no temp root makes the next timer tick clean, not measure', async ($, on) => {
  const made = await startWith($, on, { root: null, totalBytes: 0, freeableBytes: 0 })
  await made.clock.advance(MEASURE_EVERY_MS)
  expect(made.runs).toEqual(['clean', 'clean'])
})

test('a run that finds no root leaves the shared store on the earlier reading that has one', async ($, on) => {
  const state: Sweep = { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB }
  const made = await startWith($, on, state)
  state.root = null
  state.totalBytes = 0
  state.freeableBytes = 0
  await made.clock.advance(MEASURE_EVERY_MS)
  expect(made.runs).toContain('measure')
  expect(readReading(made.store.get('reading'))?.root).toBe(ROOT)
})

test('a session that finds no temp folder shows the reading of it another session stored', async ($, on) => {
  const made = machine(on, { root: null, totalBytes: 0, freeableBytes: 0 })
  made.store.set('reading', { ...SHOWN, at: NOW - 60_000 })
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  await made.clock.advance(1_000)
  const ui = await $.ui.mount({ plugin: 'temp-sweep', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(made.runs).toEqual(['clean'])
  expect(await ui.find({ type: 'Text', text: ROW_TEXT })).toBeDefined()
})

test('a start-up clean that fails is not retried: the next timer tick measures', async ($, on) => {
  const made = await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB }, 1)
  await made.clock.advance(MEASURE_EVERY_MS)
  expect(made.runs).toEqual(['clean', 'measure'])
})

test('a measure that failed in another session within 20 minutes holds the measure of this one', async ($, on) => {
  const made = await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
  made.store.set('failed', NOW + MEASURE_EVERY_MS - 1)
  await made.clock.advance(MEASURE_EVERY_MS)
  expect(made.runs).toEqual(['clean'])
})

test('a measure that finds no temp folder leaves nothing shared that holds other sessions', async ($, on) => {
  const state: Sweep = { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB }
  const made = await startWith($, on, state)
  state.root = null
  await made.clock.advance(MEASURE_EVERY_MS)
  expect(made.runs).toEqual(['clean', 'measure'])
  expect(made.store.get('failed')).toBeUndefined()
  expect(readReading(made.store.get('reading'))?.at).toBe(NOW)
})

test('the timer measures every 30 minutes even when each measure takes time', async ($, on) => {
  const made = await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
  made.flags.runMs = 60_000
  await made.clock.advance(MEASURE_EVERY_MS)
  await made.clock.advance(MEASURE_EVERY_MS)
  expect(made.runs).toEqual(['clean', 'measure', 'measure'])
})

// After /clear the session runs under a new id, which only the journal lets a later clean delete. The
// timer row has another session holding the reading fresh, so no measure runs to journal it.
const NEW_ID_REACHES = [
  ['on the next turn', async ($: Engine) => $.turn.start({ turnId: 'turn-2' } as never), 1_000],
  ['on the timer while a reading is fresh', async () => undefined, MEASURE_EVERY_MS],
] as const
for (const [when, act, wait] of NEW_ID_REACHES) {
  test(`a session id taken after the start reaches the journal ${when}`, async ($, on) => {
    const made = await startWith($, on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
    made.store.set('reading', { ...SHOWN, at: NOW + MEASURE_EVERY_MS - 1 })
    made.flags.sessionId = CLEARED
    await act($)
    await made.clock.advance(wait)
    expect(made.runs).toEqual(['clean', 'journal'])
    expect(made.ids).toEqual([SESSION, CLEARED])
  })
}

test('a session id taken while the start-up clean runs reaches the journal when the clean ends', async ($, on) => {
  const made = machine(on, { root: ROOT, totalBytes: 30 * GIB, freeableBytes: 9.1 * GIB })
  made.flags.runMs = 60_000
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  await made.clock.advance(1_000)
  made.flags.sessionId = CLEARED
  await $.turn.start({ turnId: 'turn-2' } as never)
  await made.clock.advance(60_000)
  await made.clock.advance(60_000)
  expect(made.runs).toEqual(['clean', 'journal'])
  expect(made.ids).toEqual([SESSION, CLEARED])
})
