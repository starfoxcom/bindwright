import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import { LONG, world, type Seen } from './world'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
// The default poll interval.
const POLL_MS = 30_000
// The clock of world.ts starts here, so a run created a few seconds after a command is at a known time.
const CLOCK_START_MS = 1_000
const RUN_URL = 'https://github.com/o/r/actions/runs/21'
const SILENT = { result: { stdout: '', stderr: '', interrupted: false }, text: '' }
const PRINTED_URL = { result: { stdout: `${RUN_URL}\n`, stderr: '', interrupted: false }, text: '' }
const MANIFEST = JSON.stringify({ userConfig: { pollSeconds: { type: 'number' }, timeoutMinutes: { type: 'number' } } })
const SETTINGS = 'C:/Users/me/.claude/mods-data/ci-watch/settings.json'

type RunFields = NonNullable<Seen['runs']>[string]

async function session($: Engine, on: On) {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  return { seen, clock }
}

const setRun = (seen: Seen, id: string, run: RunFields) => {
  seen.runs = { ...seen.runs, [id]: run }
}
const wakesOf = (seen: Seen) => seen.prompts.filter(text => text.startsWith('[ci-watch] Run'))
const ranGh = (seen: Seen, words: string) => seen.ghCalls.some(call => call.includes(words))

test('a watched run that completes successfully wakes the session once, with its conclusion', async ($, on) => {
  const { seen, clock } = await session($, on)
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([])
  setRun(seen, '7', { status: 'completed', conclusion: 'success', name: 'Release', url: RUN_URL, jobs: [] })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 7 (Release) in o/r: completed, success. ${RUN_URL}`])
})

test('a watched run that completes with a failure names its failed jobs and the log command', async ($, on) => {
  const { seen, clock } = await session($, on)
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  setRun(seen, '7', {
    status: 'completed',
    conclusion: 'failure',
    name: 'Release',
    url: RUN_URL,
    jobs: [
      { name: 'build', conclusion: 'failure' },
      { name: 'lint', conclusion: 'success' },
      { name: 'e2e', conclusion: 'timed_out' },
    ],
  })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([
    `[ci-watch] Run 7 (Release) in o/r: completed, failure. ${RUN_URL} Failed jobs: build, e2e. ` +
      'Read `gh run view 7 --repo o/r --log-failed` for the logs.',
  ])
})

test('a run still running past the time limit wakes the session once', LONG, async ($, on) => {
  const { seen, clock } = await session($, on)
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  await clock.advance(HOUR - POLL_MS)
  expect(wakesOf(seen)).toEqual([])
  await clock.advance(2 * POLL_MS)
  expect(wakesOf(seen)).toEqual([
    '[ci-watch] Run 7 (Release) in o/r: still in_progress after the time limit; look at why.',
  ])
  await clock.advance(HOUR)
  expect(wakesOf(seen)).toHaveLength(1)
})

test('a release finds its run by the tag it was created with, and watches that run to completion', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  await $.tool.call({ tool: 'Bash', command: 'gh release create v1.0 --repo o/r' } as never)
  seen.runList = {
    'v1.0': [{ databaseId: 9, createdAt: new Date(CLOCK_START_MS + 5_000).toISOString(), workflowName: 'Release' }],
  }
  await clock.advance(POLL_MS)
  expect(ranGh(seen, 'run view 9')).toBe(false)
  setRun(seen, '9', { status: 'completed', conclusion: 'success', name: 'Release', url: RUN_URL, jobs: [] })
  await clock.advance(POLL_MS)
  expect(ranGh(seen, 'run view 9')).toBe(true)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 9 (Release) in o/r: completed, success. ${RUN_URL}`])
})

test('a release ref with no run after five minutes is dropped, and a later run is not watched', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  await $.tool.call({ tool: 'Bash', command: 'gh release create v1.0 --repo o/r' } as never)
  await clock.advance(5 * MINUTE + POLL_MS)
  seen.runList = {
    'v1.0': [{ databaseId: 9, createdAt: new Date(CLOCK_START_MS + 1_000).toISOString(), workflowName: 'Release' }],
  }
  await clock.advance(3 * POLL_MS)
  expect(ranGh(seen, 'run view 9')).toBe(false)
  expect(wakesOf(seen)).toEqual([])
})

test('a dispatch that prints its run URL watches that run and wakes the session once', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = PRINTED_URL
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run build.yml --repo o/r' } as never)
  setRun(seen, '21', { status: 'completed', conclusion: 'success', name: 'Build', url: RUN_URL, jobs: [] })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 21 (Build) in o/r: completed, success. ${RUN_URL}`])
  await clock.advance(3 * POLL_MS)
  expect(wakesOf(seen)).toHaveLength(1)
})

test('a rerun watches the run it names, in the repo the command names', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  setRun(seen, '33', { status: 'completed', conclusion: 'failure', name: 'CI', attempt: 1, jobs: [] })
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun 33 --repo o/r --failed' } as never)
  const url = 'https://github.com/o/r/actions/runs/33'
  setRun(seen, '33', { status: 'completed', conclusion: 'success', name: 'CI', url, attempt: 2, jobs: [] })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 33 (CI) in o/r: completed, success. ${url}`])
})

test("a subagent's dispatch starts no watch", async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = PRINTED_URL
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run build.yml --repo o/r', agentId: 'x1' } as never)
  setRun(seen, '21', { status: 'completed', conclusion: 'success', name: 'Build', url: RUN_URL, jobs: [] })
  await clock.advance(3 * POLL_MS)
  expect(ranGh(seen, 'run view 21')).toBe(false)
  expect(wakesOf(seen)).toEqual([])
})

const done = (name: string, url = RUN_URL): RunFields => ({
  status: 'completed',
  conclusion: 'success',
  name,
  url,
  jobs: [],
})
const listed = (databaseId: number, workflowName: string, afterMs: number) => ({
  databaseId,
  createdAt: new Date(CLOCK_START_MS + afterMs).toISOString(),
  workflowName,
})

const REPO_FORMS: [string, string][] = [
  ['no repo flag, in a checkout of o/r', 'gh release create v1.0'],
  ['--repo=o/r', 'gh release create --repo=o/r v1.0'],
  ['-Ro/r', 'gh release create -Ro/r v1.0'],
  ['flags and flag values before the tag', 'gh release create --repo o/r --title "v0 notes" --draft=false v1.0'],
]
for (const [name, command] of REPO_FORMS) {
  test(`a release finds its repo from ${name}, with no PR on the branch`, async ($, on) => {
    const { seen, clock } = await session($, on)
    seen.toolAnswer = SILENT
    seen.checkoutRepo = 'o/r'
    await $.tool.call({ tool: 'Bash', command } as never)
    seen.runList = { 'v1.0': [listed(9, 'Release', 5_000)] }
    setRun(seen, '9', done('Release'))
    await clock.advance(POLL_MS)
    await clock.advance(POLL_MS)
    expect(wakesOf(seen)).toEqual([`[ci-watch] Run 9 (Release) in o/r: completed, success. ${RUN_URL}`])
  })
}

test('a run gh never reads wakes the session once, ten minutes past the time limit', LONG, async ($, on) => {
  const { seen, clock } = await session($, on)
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 404, repo: 'o/r' } as never)
  await clock.advance(HOUR + POLL_MS)
  expect(wakesOf(seen)).toEqual([])
  await clock.advance(10 * MINUTE)
  await clock.advance(3 * POLL_MS)
  expect(wakesOf(seen)).toEqual([
    '[ci-watch] Run 404 in o/r: gh could not read it until the time limit; check the id and the repo.',
  ])
})

test('a run gh stops reading across the time limit reports its result once a read comes back', LONG, async ($, on) => {
  const { seen, clock } = await session($, on)
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  await clock.advance(POLL_MS)
  seen.runs = {}
  await clock.advance(HOUR + POLL_MS)
  setRun(seen, '7', done('Release'))
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 7 (Release) in o/r: completed, success. ${RUN_URL}`])
})

test('a run first read long past the time limit, while gh fails, still reports its result', LONG, async ($, on) => {
  // A poll interval past the limit and its grace stands for a computer asleep through both.
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.manifest = MANIFEST
  seen.files.set(SETTINGS, `{"pollSeconds":${(HOUR + 15 * MINUTE) / 1000}}`)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  await clock.advance(HOUR + 15 * MINUTE)
  expect(wakesOf(seen)).toEqual([])
  setRun(seen, '7', done('Release'))
  await clock.advance(HOUR + 15 * MINUTE)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 7 (Release) in o/r: completed, success. ${RUN_URL}`])
})

test('a rerun whose new attempt is done before the command returns reports it', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  const url = 'https://github.com/o/r/actions/runs/33'
  setRun(seen, '33', { ...done('CI', url), conclusion: 'failure', attempt: 1 })
  seen.duringTool = () => setRun(seen, '33', { ...done('CI', url), conclusion: 'skipped', attempt: 2 })
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun 33 --repo o/r' } as never)
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([
    `[ci-watch] Run 33 (CI) in o/r: completed, skipped. ${url} ` +
      'Read `gh run view 33 --repo o/r --log-failed` for the logs.',
  ])
})

test('a watched run is in the run watches file other mods read, stamped when polled', async ($, on) => {
  const { seen, clock } = await session($, on)
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  const state = () => JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s1.runs.json') ?? '{}')
  expect(state().workflowRuns).toHaveLength(1)
  await clock.advance(POLL_MS)
  expect(state().workflowRuns[0]).toMatchObject({ polledAt: clock.now(), pollMs: POLL_MS })
  setRun(seen, '7', done('Release'))
  await clock.advance(POLL_MS)
  expect(state().workflowRuns).toEqual([])
})

const RUNS_FILE = (id: string) => `C:/Users/me/.claude/mods-data/ci-watch/${id}.runs.json`
const savedRun = (id: string) =>
  JSON.stringify({ workflowRuns: [{ startedAt: 1, watch: { repo: 'o/r', id, since: 1, label: 'Release' } }] })

test('a run watch saved before a restart is polled again and wakes the session once', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.files.set(RUNS_FILE('s1'), savedRun('7'))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  setRun(seen, '7', done('Release'))
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 7 (Release) in o/r: completed, success. ${RUN_URL}`])
  expect(JSON.parse(seen.files.get(RUNS_FILE('s1')) ?? '{}').workflowRuns).toEqual([])
})

test('a run watch carries on under the new id after a /clear, once', async ($, on) => {
  const { seen, clock } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  seen.session = 's2'
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  setRun(seen, '7', done('Release'))
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  // The turn runs, so the wake waits for its next tool result or its end.
  expect(JSON.parse(seen.files.get(RUNS_FILE('s2')) ?? '{}').workflowRuns).toMatchObject([{ wakePending: true }])
})

test('a session resumed under its old id takes over the run watches its earlier process saved', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.session = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.files.set(RUNS_FILE('s1'), savedRun('9'))
  seen.session = 's1'
  const url = 'https://github.com/o/r/actions/runs/9'
  setRun(seen, '9', done('Release', url))
  for (let poll = 0; poll < 2; poll++) await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 9 (Release) in o/r: completed, success. ${url}`])
})

test('a run done mid-turn whose wake rides a tool result leaves no run watch for other mods', async ($, on) => {
  const { seen, clock } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', { tool: 'Read' }, () => ({ result: {} as never }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  setRun(seen, '7', done('Release'))
  await clock.advance(POLL_MS)
  const state = () => JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s1.runs.json') ?? '{}')
  expect(state().workflowRuns).toMatchObject([{ wakePending: true }])
  const read = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as { context?: string[] }
  expect(read.context?.some(text => text.startsWith('[ci-watch] Run 7 (Release)'))).toBe(true)
  expect(state().workflowRuns).toEqual([])
})

test('a rerun gh cannot read around the command still reports a new attempt done by the poll', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun 33 --repo o/r' } as never)
  const url = 'https://github.com/o/r/actions/runs/33'
  const afterRerun = new Date(CLOCK_START_MS + 5_000).toISOString()
  setRun(seen, '33', { ...done('CI', url), attempt: 2, startedAt: afterRerun })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 33 (CI) in o/r: completed, success. ${url}`])
})

test('a run gh stops reading wakes the session with what it last read, past the grace', LONG, async ($, on) => {
  const { seen, clock } = await session($, on)
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  await clock.advance(POLL_MS)
  seen.runs = {}
  await clock.advance(HOUR + 10 * MINUTE + POLL_MS)
  await clock.advance(3 * POLL_MS)
  expect(wakesOf(seen)).toEqual([
    '[ci-watch] Run 7 (Release) in o/r: gh could not read it past the time limit; it last read as in_progress. ' +
      'Read `gh run view 7 --repo o/r` for where it stands.',
  ])
})

test('a release whose run lookup gh keeps refusing stops looking after five minutes', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  seen.isRunListRefused = true
  await $.tool.call({ tool: 'Bash', command: 'gh release create v1.0 --repo o/r' } as never)
  await clock.advance(5 * MINUTE + POLL_MS)
  const lookups = seen.ghCalls.filter(call => call.includes('run list')).length
  await clock.advance(3 * POLL_MS)
  expect(seen.ghCalls.filter(call => call.includes('run list'))).toHaveLength(lookups)
  const listing = (await $.command.run({ command: 'ci-watch', args: '' } as never)) as { text?: string }
  expect(listing.text).not.toContain('Runs of v1.0')
})

test('a release whose second workflow starts a poll later watches both, each waking once', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  await $.tool.call({ tool: 'Bash', command: 'gh release create v1.0 --repo o/r' } as never)
  seen.runList = { 'v1.0': [listed(9, 'Release', 5_000)] }
  setRun(seen, '9', { status: 'in_progress', name: 'Release' })
  await clock.advance(POLL_MS)
  seen.runList = { 'v1.0': [listed(9, 'Release', 5_000), listed(10, 'Pages', 40_000)] }
  setRun(seen, '10', { status: 'in_progress', name: 'Pages' })
  await clock.advance(POLL_MS)
  setRun(seen, '9', done('Release'))
  setRun(seen, '10', done('Pages'))
  await clock.advance(POLL_MS)
  await clock.advance(3 * POLL_MS)
  expect(wakesOf(seen).sort()).toEqual([
    `[ci-watch] Run 10 (Pages) in o/r: completed, success. ${RUN_URL}`,
    `[ci-watch] Run 9 (Release) in o/r: completed, success. ${RUN_URL}`,
  ])
})

test('a run its release found and the model also watches by id wakes the session once', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  await $.tool.call({ tool: 'Bash', command: 'gh release create v1.0 --repo o/r' } as never)
  seen.runList = { 'v1.0': [listed(9, 'Release', 5_000)] }
  setRun(seen, '9', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 9, repo: 'o/r' } as never)
  await clock.advance(POLL_MS)
  setRun(seen, '9', done('Release'))
  await clock.advance(POLL_MS)
  await clock.advance(3 * POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 9 (Release) in o/r: completed, success. ${RUN_URL}`])
})

test("a rerun right after a short run waits past the previous attempt's result", async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  const url = 'https://github.com/o/r/actions/runs/33'
  const secondsBefore = new Date(CLOCK_START_MS - 10_000).toISOString()
  setRun(seen, '33', { ...done('CI', url), conclusion: 'failure', attempt: 1, startedAt: secondsBefore })
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun 33 --repo o/r' } as never)
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([])
  setRun(seen, '33', { ...done('CI', url), attempt: 2 })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 33 (CI) in o/r: completed, success. ${url}`])
})

test('a rerun of one job names no run, so it watches nothing', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun --job 5555 --repo o/r' } as never)
  await clock.advance(3 * POLL_MS)
  expect(ranGh(seen, 'run view 5555')).toBe(false)
})

test('/ci-watch lists a watched run, and /ci-watch stop stops it', async ($, on) => {
  const { seen, clock } = await session($, on)
  setRun(seen, '7', { status: 'in_progress', name: 'Release' })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 7, repo: 'o/r' } as never)
  const listing = (await $.command.run({ command: 'ci-watch', args: '' } as never)) as { text?: string }
  expect(listing.text).toContain('Run 7 (run 7) (o/r)')
  await $.command.run({ command: 'ci-watch', args: 'stop' } as never)
  setRun(seen, '7', done('Release'))
  await clock.advance(3 * POLL_MS)
  expect(wakesOf(seen)).toEqual([])
})

test('a rerun started while a poll reads the run keeps its own watch, not the earlier read', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  const url = 'https://github.com/o/r/actions/runs/33'
  setRun(seen, '33', { ...done('CI', url), conclusion: 'failure', attempt: 1 })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', run: 33, repo: 'o/r' } as never)
  seen.duringRunView = async () => {
    seen.duringRunView = undefined
    await $.tool.call({ tool: 'Bash', command: 'gh run rerun 33 --repo o/r' } as never)
  }
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([])
  setRun(seen, '33', { ...done('CI', url), attempt: 2 })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 33 (CI) in o/r: completed, success. ${url}`])
})
