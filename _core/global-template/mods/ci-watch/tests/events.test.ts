import { type Engine, expect, test } from 'claude-code/testing'

import { world } from './world'

const POLL_MS = 30_000
const STATE = 'C:/Users/me/.claude/mods-data/ci-watch/s1.json'
const OPEN = 'gh pr create --repo o/r --head feature/x --base develop --title t --body-file body.md'

// A PR opens only after the research its first round asks for.
async function openPr($: Engine): Promise<void> {
  for (const query of ['one', 'two', 'three', 'four', 'five']) {
    await $.tool.call({ tool: 'WebSearch', query } as never)
  }
  await $.tool.call({ tool: 'Bash', command: OPEN } as never)
}

// Each line as `<event> <subject>: <detail>`, without the time and the load's name.
const steps = (events: string[]) => events.map(line => line.split(' ').slice(2).join(' '))

test('a watched PR logs its start, its settling and its wake, in order', async ($, on) => {
  const { seen, clock } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await openPr($)
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  const pr = steps(seen.events).filter(step => step.includes(' o/r#7'))
  expect(pr.map(step => step.split(' o/r#7')[0])).toEqual([
    'watch started',
    'settled',
    'wake held',
    'wake sent',
  ])
  expect(pr[1]).toMatch(/: passed$/)
})

test('a refused wake logs each refusal with its reason, then the give-up', async ($, on) => {
  const { seen, clock } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  seen.isReadable = true
  seen.refusals = 3
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await openPr($)
  seen.bucket = 'pass'
  for (let poll = 0; poll < 8; poll++) await clock.advance(POLL_MS)
  const refused = steps(seen.events).filter(step => step.startsWith('wake refused o/r#7'))
  expect(refused.filter(step => step.endsWith('a hook dropped it (refused)'))).toHaveLength(3)
  expect(refused.filter(step => step.endsWith('given up after 3 tries'))).toHaveLength(1)
  expect(seen.prompts).toHaveLength(0)
})

test('a watch missing from the saved file another load wrote is logged as dropped', async ($, on) => {
  const { seen, clock } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await openPr($)
  seen.files.set(STATE, JSON.stringify({ watches: [], isTurnRunning: false }))
  await clock.advance(POLL_MS)
  const dropped = steps(seen.events).filter(step => step.startsWith('dropped o/r#7'))
  expect(dropped).toEqual([expect.stringMatching(/not in the saved file/)])
})
