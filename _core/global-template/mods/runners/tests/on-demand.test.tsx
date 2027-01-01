import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'
import { IDLE_STOP_MS, START_AGAIN_MS } from '../hooks/demand'

// An on-demand set against a faked machine: what the row's checks start and stop by themselves.
const NOW = Date.UTC(2027, 0, 1, 12)
const MINUTE_MS = 60_000
const DATA = 'C:/Users/me/.claude/mods-data/runners'
const RECORD_KEY = 'demand:my-game'
const HOLD_KEY = 'hold:my-game'
const SET = {
  label: 'my-game',
  processes: ['Runner.Listener'],
  repo: 'me/my-game',
  start: ['start-runners'],
  stop: [['stop-runners']],
  onDemand: true,
}

// What the machine and GitHub hold; a test changes it between checks. `isReadable` off fails every `gh` call.
// `isJobLate`: a job starts once a check has finished its reading, when it saves what it decided. `holdFileAt`: when a
// script wrote the hold file. `duringStart` runs while the start command does, `isListed` off is an organization's set.
// `folder` is the data folder: one that fails to list, or none. `other` is how a second repo lists its runner,
// and `isMineRead` off fails the first repo's list. `duringList` runs while a folder is listed.
function world(on: On, entry: object = SET) {
  const state = {
    isUp: false, queued: 0, running: 0, isBusy: false, isReadable: true, isListed: true, startExit: 0, isJobLate: false,
    isStoreUp: true, isStoreFull: false, holdFileAt: undefined as number | undefined, duringStart: () => {},
    duringStop: () => {}, duringList: () => {},
    folder: 'there' as 'there' | 'failing' | 'missing', other: 'offline', isMineRead: true,
  }
  const store = new Map<string, unknown>()
  const runs: string[][] = []
  const clock = mock.clock(on, { now: NOW })
  const github = (path: string): string | null => {
    const started = new Date(NOW).toISOString()
    if (path.includes('me/other/actions/runners?')) return `two\t${state.other}\tfalse\n`
    if (path.includes('/actions/runners?') && !state.isMineRead) return null
    if (path.includes('/actions/runners?') && !state.isListed) return ''
    if (path.includes('/actions/runners?')) return `one\t${state.isUp ? 'online' : 'offline'}\t${state.isBusy}\n`
    if (path.includes('status=queued')) return `${started}\n`.repeat(state.queued)
    if (path.includes('status=in_progress')) return `${started}\n`.repeat(state.running)
    return null
  }
  const answer = (argv: string[]): string | null => {
    if (argv[0] === 'gh') return state.isReadable ? github(argv.find(word => word.startsWith('repos/')) ?? '') : null
    if (argv[0] === 'start-runners') state.duringStart()
    if (argv[0] === 'start-runners') state.isUp = state.startExit === 0
    if (argv[0] === 'start-runners' && state.startExit !== 0) return null
    if (argv[0] === 'stop-runners') state.duringStop()
    if (argv[0] === 'stop-runners') state.isUp = false
    if (argv[0] === 'tasklist') return state.isUp ? '"Runner.Listener.exe","1"\r\n' : ''
    return argv[0] === 'node' ? '0\n' : ''
  }
  mock.env(on, { USERPROFILE: 'C:/Users/me', OS: 'Windows_NT' })
  on('fs.read', ($, e) => {
    if (e.path.replaceAll('\\', '/') !== `${DATA}/runners.json`) throw new Error('ENOENT')
    return { value: JSON.stringify([entry]) }
  })
  on('fs.list', ($, e) => {
    state.duringList()
    const isData = e.path.replaceAll('\\', '/') === DATA
    if (isData && state.folder !== 'there') throw new Error('cannot list')
    const runners = { name: 'runners', kind: 'directory', size: 0, mtimeMs: 1, isLink: false }
    if (!isData) return { value: state.folder === 'missing' ? [] : [runners] } as never
    const hold = { name: 'My-Game.hold', kind: 'file', size: 1, mtimeMs: state.holdFileAt, isLink: false }
    return { value: state.holdFileAt === undefined ? [] : [hold] } as never
  })
  on('store.get', ($, e) => {
    if (!state.isStoreUp) throw new Error('store unreadable')
    return { value: store.get(e.key) }
  })
  on('store.set', ($, e) => {
    if (!state.isStoreUp || state.isStoreFull) throw new Error('store unwritable')
    store.set(e.key, e.value)
    if (state.isJobLate) Object.assign(state, { running: 1, isBusy: true })
    return { value: undefined } as never
  })
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    const out = answer([...e.argv])
    return { value: { exitCode: out === null ? 1 : 0, stdout: out ?? '', stderr: '' } } as never
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  on('ui.render', () => ({ type: 'Box', props: { key: 'beneath' }, children: [] }) as never)
  const count = (program: string) => runs.filter(argv => argv[0] === program).length
  return { state, store, runs, clock, starts: () => count('start-runners'), stops: () => count('stop-runners') }
}

const begin = ($: Engine) => $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
const props = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
const mount = ($: Engine) => $.ui.mount({ plugin: 'runners', surface: 'terminal', component: 'AbovePrompt', props })
const rowNow = async ($: Engine) =>
  ((await $.command.run({ command: 'runners', args: 'phone' } as never)) as { text: string }).text

test('a waiting run starts the set, and the row shows it on', async ($, on) => {
  const { state, clock, starts, stops } = world(on)
  await begin($)
  await clock.advance(MINUTE_MS)
  expect(starts()).toBe(0)

  state.queued = 1
  await clock.advance(MINUTE_MS)
  expect(starts()).toBe(1)
  expect(await rowNow($)).toContain('my-game on')

  // The job takes the queued run; the set stays on for as long as it runs.
  Object.assign(state, { queued: 0, running: 1, isBusy: true })
  await clock.advance(3 * IDLE_STOP_MS)
  expect([starts(), stops()]).toEqual([1, 0])
})

test('a start that fails says so on the row and is tried again ten minutes later', async ($, on) => {
  const { state, clock, starts } = world(on)
  Object.assign(state, { queued: 1, startExit: 1 })
  await begin($)
  await clock.advance(START_AGAIN_MS - MINUTE_MS)
  expect(starts()).toBe(1)
  expect(await rowNow($)).toContain('start failed')
  await clock.advance(2 * MINUTE_MS)
  expect(starts()).toBe(2)
})

test('a set with no work for ten minutes stops', async ($, on) => {
  const { state, clock, stops } = world(on)
  state.isUp = true
  await begin($)
  await clock.advance(IDLE_STOP_MS - MINUTE_MS)
  expect(stops()).toBe(0)
  await clock.advance(2 * MINUTE_MS)
  expect(stops()).toBe(1)
  expect(await rowNow($)).toContain('my-game off')
})

test('a job that started during the last reading keeps the set on', async ($, on) => {
  const { state, clock, stops } = world(on)
  state.isUp = true
  await begin($)
  await clock.advance(IDLE_STOP_MS - MINUTE_MS)
  // The check's own reading finds no work; the read right before the stop finds the job.
  state.isJobLate = true
  await clock.advance(MINUTE_MS)
  expect(stops()).toBe(0)
})

test('reads that fail start and stop nothing', async ($, on) => {
  const { state, clock, starts, stops } = world(on)
  Object.assign(state, { isUp: true, isReadable: false })
  await begin($)
  await clock.advance(3 * IDLE_STOP_MS)
  expect([starts(), stops()]).toEqual([0, 0])
})

test('a set whose repo lists no runners starts, and is left on since a job may run', async ($, on) => {
  const { state, clock, starts, stops } = world(on)
  Object.assign(state, { queued: 1, isListed: false })
  await begin($)
  await clock.advance(MINUTE_MS)
  state.queued = 0
  await clock.advance(3 * IDLE_STOP_MS)
  expect([starts(), stops()]).toEqual([1, 0])
})

test('Stop holds the set off until Start, which the next check does not run again', async ($, on) => {
  const { state, clock, starts, stops } = world(on)
  state.isUp = true
  await begin($)
  await clock.advance(1_000)
  const ui = await mount($)
  await ui.press({ key: 'runner-stop-0' })
  expect(stops()).toBe(1)

  state.queued = 1
  await clock.advance(3 * START_AGAIN_MS)
  expect(starts()).toBe(0)

  // The runners take a while to come up, and GitHub lists them as offline until then.
  state.startExit = 1
  await ui.redraw()
  await ui.press({ key: 'runner-start-0' })
  await clock.advance(START_AGAIN_MS - MINUTE_MS)
  expect(starts()).toBe(1)
  await clock.advance(2 * MINUTE_MS)
  expect(starts()).toBe(2)
})

test('with a store that cannot be read nothing starts by itself, and a Start counts later', async ($, on) => {
  const { state, clock, starts } = world(on)
  Object.assign(state, { queued: 1, isStoreUp: false })
  await begin($)
  await clock.advance(START_AGAIN_MS)
  expect(starts()).toBe(0)
  const ui = await mount($)
  await ui.press({ key: 'runner-start-0' })
  state.isUp = false
  await clock.advance(START_AGAIN_MS + MINUTE_MS)
  expect(starts()).toBe(1)
  state.isStoreUp = true
  await clock.advance(2 * MINUTE_MS)
  expect(starts()).toBe(2)
})

test('a Stop that could not be saved holds the set here, and is saved once the store works', async ($, on) => {
  const { state, store, clock, starts } = world(on)
  Object.assign(state, { isUp: true, isStoreFull: true })
  await begin($)
  await clock.advance(1_000)
  const ui = await mount($)
  await ui.press({ key: 'runner-stop-0' })
  state.queued = 1
  await clock.advance(START_AGAIN_MS + MINUTE_MS)
  expect([starts(), store.has(HOLD_KEY)]).toEqual([0, false])
  state.isStoreFull = false
  await clock.advance(MINUTE_MS)
  expect(store.get(HOLD_KEY)).toMatchObject({ isHeld: true })
  expect(starts()).toBe(0)
})

test("another session's Stop counts over an earlier Start that could not be saved", async ($, on) => {
  const { state, store, clock, starts } = world(on)
  Object.assign(state, { queued: 1, isStoreFull: true })
  store.set(HOLD_KEY, { isHeld: true, at: NOW })
  await begin($)
  await clock.advance(MINUTE_MS)
  const ui = await mount($)
  await ui.press({ key: 'runner-start-0' })
  expect(starts()).toBe(1)
  store.set(HOLD_KEY, { isHeld: true, at: NOW + 2 * MINUTE_MS })
  Object.assign(state, { isUp: false, isStoreFull: false })
  await clock.advance(3 * START_AGAIN_MS)
  expect(starts()).toBe(1)
  expect(store.get(HOLD_KEY)).toEqual({ isHeld: true, at: NOW + 2 * MINUTE_MS })
})

test("a Start does not write over another session's Stop made while it was being saved", async ($, on) => {
  const { state, store, clock, starts } = world(on)
  await begin($)
  await clock.advance(1_000)
  const ui = await mount($)
  const stop = { isHeld: true, at: NOW + 1_000 }
  state.duringList = () => void store.set(HOLD_KEY, stop)
  await ui.press({ key: 'runner-start-0' })
  state.duringList = () => {}
  state.queued = 1
  await clock.advance(3 * START_AGAIN_MS)
  expect([starts(), store.get(HOLD_KEY)]).toEqual([0, stop])
})

test('a Stop that an older press was written over is saved again', async ($, on) => {
  const { state, store, clock, starts } = world(on)
  state.isUp = true
  await begin($)
  await clock.advance(MINUTE_MS)
  const ui = await mount($)
  // The older Start of another session lands right after this Stop, before any check has read it.
  let isWritten = false
  state.duringStop = () => {
    if (!isWritten) store.set(HOLD_KEY, { isHeld: false, at: NOW })
    isWritten = true
  }
  await ui.press({ key: 'runner-stop-0' })
  state.queued = 1
  await clock.advance(3 * START_AGAIN_MS)
  expect(store.get(HOLD_KEY)).toMatchObject({ isHeld: true })
  expect(starts()).toBe(0)
})

test('Stop pressed in another session during a Start by hand leaves the set off', async ($, on) => {
  const { state, store, clock, starts, stops } = world(on)
  await begin($)
  await clock.advance(1_000)
  const ui = await mount($)
  state.duringStart = () => void store.set(HOLD_KEY, { isHeld: true, at: NOW + 1_000 })
  await ui.press({ key: 'runner-start-0' })
  expect([starts(), stops(), state.isUp]).toEqual([1, 1, false])
})

for (const isStoreUp of [true, false]) {
  const store = isStoreUp ? 'a store that works' : 'a store that fails at the press'
  test(`Stop counts over a Start from before the clock was set back, with ${store}`, async ($, on) => {
    const { state, store, clock, starts, stops } = world(on)
    store.set(HOLD_KEY, { isHeld: false, at: NOW + 5 * 3_600_000 })
    state.isUp = true
    await begin($)
    await clock.advance(1_000)
    const ui = await mount($)
    state.isStoreUp = isStoreUp
    await ui.press({ key: 'runner-stop-0' })
    expect(stops()).toBe(1)
    Object.assign(state, { isStoreUp: true, queued: 1 })
    await clock.advance(3 * START_AGAIN_MS)
    expect(store.get(HOLD_KEY)).toMatchObject({ isHeld: true, at: NOW + 1_000 })
    expect(starts()).toBe(0)
  })
}

test('a hold file from before the clock was set back stays older than a Start once its time comes', async ($, on) => {
  const { state, clock, starts, stops } = world(on)
  Object.assign(state, { queued: 1, folder: 'failing', holdFileAt: NOW + START_AGAIN_MS })
  await begin($)
  await clock.advance(1_000)
  const ui = await mount($)
  await ui.press({ key: 'runner-start-0' })
  state.folder = 'there'
  await clock.advance(2 * START_AGAIN_MS)
  state.isUp = false
  await clock.advance(MINUTE_MS)
  expect([starts(), stops()]).toEqual([2, 0])
})

test('a store that fails during a start cuts no job of the runner that was on', async ($, on) => {
  const { state, clock, starts, stops } = world(on, { ...SET, repo: ['me/my-game', 'me/other'] })
  Object.assign(state, { isUp: true, running: 1, isBusy: true })
  state.duringStart = () => void Object.assign(state, { isStoreUp: false })
  await begin($)
  await clock.advance(3 * START_AGAIN_MS)
  expect([starts(), stops()]).toEqual([1, 0])
})

test("a runner known to be offline is brought back though another repo's list fails", async ($, on) => {
  const { state, clock, starts } = world(on, { ...SET, repo: ['me/my-game', 'me/other'] })
  Object.assign(state, { isUp: true, queued: 1, isMineRead: false })
  await begin($)
  await clock.advance(1_000)
  expect(starts()).toBe(1)
})

test('a data folder that cannot be listed may hold the set, and one that is not there does not', async ($, on) => {
  const { state, clock, starts } = world(on)
  Object.assign(state, { queued: 1, folder: 'failing' })
  await begin($)
  await clock.advance(START_AGAIN_MS)
  expect(starts()).toBe(0)
  state.folder = 'missing'
  await clock.advance(MINUTE_MS)
  expect(starts()).toBe(1)
})

test('a Start that could not see the hold file counts over the one written before it', async ($, on) => {
  const { state, clock, starts } = world(on)
  Object.assign(state, { queued: 1, folder: 'failing', holdFileAt: NOW - MINUTE_MS })
  await begin($)
  await clock.advance(MINUTE_MS)
  const ui = await mount($)
  await ui.press({ key: 'runner-start-0' })
  Object.assign(state, { isUp: false, folder: 'there' })
  await clock.advance(START_AGAIN_MS + MINUTE_MS)
  expect(starts()).toBe(2)
  Object.assign(state, { isUp: false, holdFileAt: NOW + START_AGAIN_MS + 2 * MINUTE_MS })
  await clock.advance(2 * START_AGAIN_MS)
  expect(starts()).toBe(2)
})

test('Stop pressed in another session while the start command runs leaves the set off', async ($, on) => {
  const { state, store, clock, starts, stops } = world(on)
  state.queued = 1
  state.duringStart = () => void store.set(HOLD_KEY, { isHeld: true, at: NOW })
  await begin($)
  await clock.advance(3 * START_AGAIN_MS)
  expect([starts(), stops(), state.isUp]).toEqual([1, 1, false])
})

test('a hold file keeps the set off until Start, and again once a script writes it anew', async ($, on) => {
  const { state, clock, starts, stops } = world(on)
  Object.assign(state, { queued: 1, holdFileAt: 5 })
  await begin($)
  await clock.advance(START_AGAIN_MS)
  expect(starts()).toBe(0)
  const ui = await mount($)
  await ui.press({ key: 'runner-start-0' })
  expect(starts()).toBe(1)

  // A runner that goes down later comes back by itself, until the script holds the set again.
  state.isUp = false
  await clock.advance(START_AGAIN_MS + MINUTE_MS)
  expect(starts()).toBe(2)
  Object.assign(state, { isUp: false, holdFileAt: 6 })
  await clock.advance(3 * START_AGAIN_MS)
  expect([starts(), stops()]).toEqual([2, 0])
})

test("a session goes by another one's check of the same minute, and by its start", async ($, on) => {
  const { state, store, runs, clock, starts } = world(on)
  state.queued = 1
  store.set(RECORD_KEY, { checkedAt: NOW, startedAt: NOW })
  await begin($)
  await clock.advance(1_000)
  expect(runs.some(argv => argv.some(word => word.includes('status=in_progress')))).toBe(false)
  await clock.advance(START_AGAIN_MS - MINUTE_MS)
  expect(starts()).toBe(0)
})

const NOT_ON_DEMAND: [name: string, entry: object][] = [
  ['not marked', { ...SET, onDemand: undefined }],
  ['marked, with no stop command', { ...SET, stop: undefined }],
  ['marked, with no repo', { ...SET, repo: undefined }],
]
for (const [name, entry] of NOT_ON_DEMAND) {
  test(`a set starts and stops only by its buttons when it is ${name}`, async ($, on) => {
    const { state, clock, starts, stops } = world(on, entry)
    state.queued = 1
    await begin($)
    await clock.advance(START_AGAIN_MS)
    Object.assign(state, { queued: 0, isUp: true })
    await clock.advance(3 * IDLE_STOP_MS)
    expect([starts(), stops()]).toEqual([0, 0])
  })
}
