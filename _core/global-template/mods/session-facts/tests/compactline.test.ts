import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// The line the ctx row marks: the one the tasks mod publishes, while the compaction point it is a share of
// is known. Never a guess of this mod's own when that mod publishes none.

const NOW = Date.UTC(2026, 9, 2, 16, 0, 0)
const BREAKDOWN = { rawMaxTokens: 500_000, autoCompactThreshold: 467_000 }
const UNLOADED = Symbol('the tasks mod not loaded')

function world(on: On, published: number | null | typeof UNLOADED, breakdown: object | undefined) {
  const seen: { line?: unknown } = {}
  mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  const zone = { exitCode: 0, stdout: '420 America/Phoenix\n', stderr: '' }
  on('process.run', () => ({ value: { ...zone, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.usage', ($, e) => ({
    value: {
      startedAt: 0,
      context: { tokens: 250_000, window: 500_000, ...(e.breakdown && breakdown ? { breakdown } : {}) },
      rateLimits: [],
    },
  }) as never)
  on('state.get', { plugin: 'tasks', key: 'compactLine' }, () => {
    if (published === UNLOADED) throw new Error('no such state')
    return { value: { value: published, version: 1 } } as never
  })
  on('state.set', { plugin: 'session-facts', key: 'budgets' }, ($, e, next) => {
    seen.line = (e.value as { compactLine?: number } | null)?.compactLine
    return next(e)
  })
  on('fs.write', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  return seen
}

const CASES: [string, number | null | typeof UNLOADED, object | undefined, number | undefined][] = [
  ['its default line', 0.85, BREAKDOWN, 0.85],
  ['a lower line', 0.7, BREAKDOWN, 0.7],
  ['no compaction coming', null, BREAKDOWN, undefined],
  ['the tasks mod not loaded', UNLOADED, BREAKDOWN, undefined],
  ['no compaction point known', 0.85, undefined, undefined],
]
for (const [name, published, breakdown, line] of CASES)
  test(`the row's compaction line with ${name}`, async ($, on) => {
    const seen = world(on, published, breakdown)
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'hello' } as never)
    expect(seen.line).toBe(line)
  })
