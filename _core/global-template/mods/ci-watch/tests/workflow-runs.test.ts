import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import { world, type Seen } from './world'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
// The default poll interval.
const POLL_MS = 30_000
// The clock of world.ts starts here, so a run created a few seconds after a command is at a known time.
const CLOCK_START_MS = 1_000
const RUN_URL = 'https://github.com/o/r/actions/runs/21'
const SILENT = { result: { stdout: '', stderr: '', interrupted: false }, text: '' }
const PRINTED_URL = { result: { stdout: `${RUN_URL}\n`, stderr: '', interrupted: false }, text: '' }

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

test('a run still running past the time limit wakes the session once', async ($, on) => {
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

test('a release reads its tag past the flags and flag values written before it', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  const command = 'gh release create --repo o/r --title "v0 notes" --draft=false v1.0'
  await $.tool.call({ tool: 'Bash', command } as never)
  seen.runList = {
    'v1.0': [{ databaseId: 9, createdAt: new Date(CLOCK_START_MS + 5_000).toISOString(), workflowName: 'Release' }],
  }
  setRun(seen, '9', { status: 'completed', conclusion: 'success', name: 'Release', url: RUN_URL, jobs: [] })
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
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

test('a dispatch that prints its run URL watches that run', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = PRINTED_URL
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run build.yml --repo o/r' } as never)
  setRun(seen, '21', { status: 'completed', conclusion: 'success', name: 'Build', url: RUN_URL, jobs: [] })
  await clock.advance(POLL_MS)
  expect(wakesOf(seen)).toEqual([`[ci-watch] Run 21 (Build) in o/r: completed, success. ${RUN_URL}`])
})

test('a rerun watches the run it names, in the repo the command names', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = SILENT
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun 33 --repo o/r --failed' } as never)
  const url = 'https://github.com/o/r/actions/runs/33'
  setRun(seen, '33', { status: 'completed', conclusion: 'success', name: 'CI', url, jobs: [] })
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

test('a completed run wakes the session once, however many polls follow', async ($, on) => {
  const { seen, clock } = await session($, on)
  seen.toolAnswer = PRINTED_URL
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run build.yml --repo o/r' } as never)
  setRun(seen, '21', { status: 'completed', conclusion: 'success', name: 'Build', url: RUN_URL, jobs: [] })
  await clock.advance(POLL_MS)
  await clock.advance(3 * POLL_MS)
  expect(wakesOf(seen)).toHaveLength(1)
})
