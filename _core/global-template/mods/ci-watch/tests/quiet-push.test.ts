import { type Engine, expect, test } from 'claude-code/testing'

import { world } from './world'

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
