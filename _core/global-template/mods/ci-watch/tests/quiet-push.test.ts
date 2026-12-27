import { type Engine, expect, test } from 'claude-code/testing'

import { LONG, world } from './world'

const POLL_MS = 30_000
const OPEN = [
  'gh pr create --repo o/r --head feature/x --base develop --title t',
  '--body-file "C:/Users/me/.claude/jobs/j1/tmp/pr-update.md"',
].join(' ')
const QUIET_PUSH = [
  'cd C:/repo && git add -A && git commit -q -m "fix: x" && git log --oneline -1',
  '&& git push -q -u origin feature/x 2>&1 | tail -1; gh pr view 5 --repo o/r --json body --jq .body',
].join(' ')
// The earlier PR's body, as the push's trailing `gh pr view` prints it: it links another PR on a line of its own.
const EARLIER_BODY = 'Part of the update round.\nhttps://github.com/o/r/pull/3\n'

async function research($: Engine) {
  for (const query of ['one', 'two', 'three', 'four', 'five']) {
    await $.tool.call({ tool: 'WebSearch', query } as never)
  }
}

const ROWS = [
  { name: 'a quiet push whose command prints an earlier PR body', pushOut: EARLIER_BODY },
  { name: 'a quiet push that prints nothing', pushOut: '' },
]

test('a practice push starts no watch, and a real one does', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push --dry-run origin feature/x' } as never)
  await clock.advance(POLL_MS)
  expect(seen.checksRead).toBe(0)
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await clock.advance(POLL_MS)
  expect(seen.checksRead).toBeGreaterThan(0)
})

// The session's push is 65 minutes old when the last head appears, the practice push 15.
test("a practice push leaves a running watch's push time alone", LONG, async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await clock.advance(50 * 60_000)
  seen.head = 'b2'
  await clock.advance(POLL_MS)
  await $.tool.call({ tool: 'Bash', command: 'git push --dry-run origin feature/x' } as never)
  await clock.advance(15 * 60_000)
  seen.head = 'b3'
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(0)
})

for (const row of ROWS) {
  test(`${row.name}, then a PR opened in its own call, wakes the session for the new PR`, async ($, on) => {
    const { seen, clock } = world(on)
    on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
    seen.isReadable = true
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    await research($)
    // No PR exists for the branch when it is pushed.
    seen.prState = 'CLOSED'
    seen.toolAnswer = { result: { stdout: row.pushOut, stderr: '', interrupted: false }, text: row.pushOut }
    await $.tool.call({ tool: 'Bash', command: QUIET_PUSH } as never)
    seen.toolAnswer = undefined
    seen.prState = 'OPEN'
    const opened = await $.tool.call({ tool: 'Bash', command: OPEN } as never)
    expect(opened).not.toHaveProperty('deny')
    seen.bucket = 'pass'
    for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
    expect(seen.prompts.filter(p => p.includes('o/r#7'))).toHaveLength(1)
  })
}

// A save made by anything else (another hook, or a poll that ran long and overlapped the next tick) lands after
// the settling poll laid the outcome into memory and before it reads the file again to see whether another load
// already woke the session: the file then records the outcome, though no wake went out.
test('a save that lands while the settling poll checks its ownership keeps the wake', async ($, on) => {
  const { seen, clock } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await research($)
  await $.tool.call({ tool: 'Bash', command: OPEN } as never)
  await clock.advance(POLL_MS)
  seen.bucket = 'pass'
  // The first owner read once the poll settled the watch: its check that no newer load took over.
  let isSaved = false
  seen.duringOwnerRead = () => {
    if (!seen.events.some(line => line.includes(' settled o/r#7'))) return undefined
    seen.duringOwnerRead = undefined
    isSaved = true
    return $.tool.call({ tool: 'mcp__ci-watch__watch', pr: 8, repo: 'o/r' } as never)
  }
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(isSaved).toBe(true)
  expect(seen.prompts.filter(p => p.includes('o/r#7'))).toHaveLength(1)
})
