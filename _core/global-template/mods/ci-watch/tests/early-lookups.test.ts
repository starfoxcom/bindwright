import { type Engine, expect, test } from 'claude-code/testing'

import { world } from './world'

const PUSH = 'git push origin feature/x'
const POLL_MS = 30_000
const at = (ms: number) => new Date(ms).toISOString()
const bash = async ($: Engine, command: string) =>
  (await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }

async function lookUp($: Engine, ...queries: string[]) {
  for (const query of queries) await $.tool.call({ tool: 'WebSearch', query } as never)
}

// The session pushes at 0:01, looks things up at 1:01 and at 2:01, and the round settles red after that.
// `doneAt` is when GitHub says the failed check finished.
const ROWS = [
  { name: 'made after the first check failed all count', doneAt: at(31_000), held: undefined },
  { name: 'made before the first check failed do not count', doneAt: at(91_000), held: '2 more to go' },
  { name: 'count from the wake on when GitHub gives no time', doneAt: '0001-01-01T00:00:00Z', held: '5 more to go' },
]

for (const row of ROWS) {
  test(`lookups ${row.name}`, async ($, on) => {
    const { seen, clock } = world(on)
    on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
    seen.isReadable = true
    seen.bucket = 'pending'
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    await bash($, PUSH)
    await clock.advance(2 * POLL_MS)
    await lookUp($, 'one', 'two')
    await clock.advance(2 * POLL_MS)
    await lookUp($, 'three', 'four', 'five')
    Object.assign(seen, { bucket: 'fail', buildDoneAt: row.doneAt })
    for (let i = 0; i < 6; i++) await clock.advance(POLL_MS)
    expect(seen.prompts.length).toBe(1)
    const { deny } = await bash($, 'git commit -m "fix it"')
    if (row.held) expect(String(deny)).toContain(row.held)
    else expect(deny).toBeUndefined()
  })
}
