import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'
import { IDLE_STOP_MS, newerDemand, parseHeld, START_AGAIN_MS, withHold } from '../hooks/demand'

// An on-demand set against a faked machine: what the row's checks start and stop by themselves.
const NOW = Date.UTC(2027, 0, 1, 12)
const MINUTE_MS = 60_000
const DATA = 'C:/Users/me/.claude/mods-data/runners'
const HELD_FILE = `${DATA}/held.json`
const RECORD_KEY = 'demand:my-game'
const SET = {
  label: 'my-game',
  processes: ['Runner.Listener'],
  repo: 'me/my-game',
  start: ['start-runners'],
  stop: [['stop-runners']],
  onDemand: true,
}

// What the machine and GitHub hold; a test changes it between checks. `isReadable` off fails every `gh` call.
// `isJobLate`: a job starts once a check has finished its reading, when it saves what it decided.
function world(on: On, entry: object = SET, files: Record<string, string> = {}) {
  const state = { isUp: false, queued: 0, running: 0, isBusy: false, isReadable: true, startExit: 0, isJobLate: false }
  const store = new Map<string, unknown>()
  const runs: string[][] = []
  const clock = mock.clock(on, { now: NOW })
  files[`${DATA}/runners.json`] = JSON.stringify([entry])
  const github = (path: string): string | null => {
    const started = new Date(NOW).toISOString()
    if (path.includes('/actions/runners?')) return `one\t${state.isUp ? 'online' : 'offline'}\t${state.isBusy}\n`
    if (path.includes('status=queued')) return `${started}\n`.repeat(state.queued)
    if (path.includes('status=in_progress')) return `${started}\n`.repeat(state.running)
    return null
  }
  const answer = (argv: string[]): string | null => {
    if (argv[0] === 'gh') return state.isReadable ? github(argv.find(word => word.startsWith('repos/')) ?? '') : null
    if (argv[0] === 'start-runners') state.isUp = state.startExit === 0
    if (argv[0] === 'start-runners' && state.startExit !== 0) return null
    if (argv[0] === 'stop-runners') state.isUp = false
    if (argv[0] === 'tasklist') return state.isUp ? '"Runner.Listener.exe","1"\r\n' : ''
    return argv[0] === 'node' ? '0\n' : ''
  }
  mock.env(on, { USERPROFILE: 'C:/Users/me', OS: 'Windows_NT' })
  on('fs.read', ($, e) => {
    const text = files[e.path.replaceAll('\\', '/')]
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', ($, e) => {
    files[e.path.replaceAll('\\', '/')] = e.text
    return { value: undefined }
  })
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => {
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
  return { state, store, files, runs, clock, starts: () => count('start-runners'), stops: () => count('stop-runners') }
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

test('Stop on the row holds the set off until Start', async ($, on) => {
  const { state, files, clock, starts, stops } = world(on)
  state.isUp = true
  await begin($)
  await clock.advance(1_000)
  const ui = await mount($)
  await ui.press({ key: 'runner-stop-0' })
  expect(stops()).toBe(1)
  expect(JSON.parse(files[HELD_FILE] ?? '{}')).toEqual({ 'my-game': true })

  state.queued = 1
  await clock.advance(3 * START_AGAIN_MS)
  expect(starts()).toBe(0)

  await ui.redraw()
  await ui.press({ key: 'runner-start-0' })
  expect(starts()).toBe(1)
  expect(JSON.parse(files[HELD_FILE] ?? '{}')).toEqual({})
})

test('a hold a script wrote counts as one from the row', async ($, on) => {
  const { state, clock, starts } = world(on, SET, { [HELD_FILE]: '\uFEFF{ "My-Game": true }' })
  state.queued = 1
  await begin($)
  await clock.advance(START_AGAIN_MS)
  expect(starts()).toBe(0)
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
    const { state, files, clock, starts, stops } = world(on, entry)
    state.queued = 1
    await begin($)
    await clock.advance(START_AGAIN_MS)
    Object.assign(state, { queued: 0, isUp: true })
    await clock.advance(3 * IDLE_STOP_MS)
    expect([starts(), stops()]).toEqual([0, 0])
    expect(files[HELD_FILE]).toBeUndefined()
  })
}

test('held.json: what it holds, what one label changes, and a text that does not parse', () => {
  expect(parseHeld('')).toEqual([])
  expect(parseHeld('{"A": true, "b": false, "c": 1}')).toEqual(['a'])
  expect([parseHeld('{"a": tr'), parseHeld('["a"]'), parseHeld('null')]).toEqual([undefined, undefined, undefined])
  const both = withHold('{"a": true}', 'B', true)
  expect(parseHeld(both)).toEqual(['a', 'b'])
  expect(parseHeld(withHold(both, 'A', false))).toEqual(['b'])
  expect(parseHeld(withHold('{"a": tr', 'b', true))).toEqual(['b'])
})

test("the newer of the shared record and the session's own is used", () => {
  const own = { checkedAt: NOW }
  expect(newerDemand(undefined, own)).toBe(own)
  expect(newerDemand('broken', own)).toBe(own)
  expect(newerDemand({ checkedAt: NOW - 1 }, own)).toBe(own)
  expect(newerDemand({ checkedAt: NOW + 1, startedAt: NOW }, own)).toEqual({ checkedAt: NOW + 1, startedAt: NOW })
  expect(newerDemand(undefined, undefined)).toBeUndefined()
})
