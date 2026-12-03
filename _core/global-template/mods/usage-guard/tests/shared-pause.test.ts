import { expect, test } from 'claude-code/testing'
import { doWork, endTurn, PAUSE_FILE, pauseOf, RESET, start, world, writeElsewhere } from './world'

// The pause file every session shares, on a build whose file writes take a version: a session writes it only
// over what it read, so a change another session made meanwhile is never lost.

const LONG = { timeoutMs: 15_000 }
const LATER = '2026-10-02T22:00:00.000Z'
const DISARM_FILE = 'C:/Users/me/.claude/mods-data/usage-guard/disarm.json'

test('a cancel of every session keeps a later reset another session set meanwhile', LONG, async ($, on) => {
  const seen = world(on)
  seen.versions = new Map()
  await start($)
  await doWork($)
  seen.limits = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
  await endTurn($)
  const paused = pauseOf(seen)
  expect(paused?.status).toBe('active')
  // Another session extends the pause after this one read it for the cancel, which follows the disarm mark,
  // and before it writes the cancel.
  seen.duringRead = path => {
    if (path !== PAUSE_FILE || !seen.files.has(DISARM_FILE)) return
    seen.duringRead = undefined
    const extended = { ...paused, resetsAt: LATER, wakeAt: Date.parse(LATER) + 120_000 }
    writeElsewhere(seen, PAUSE_FILE, JSON.stringify(extended))
  }
  await $.command.run({ command: 'usage-guard', args: 'disarm-global' } as never)

  expect([pauseOf(seen)?.status, pauseOf(seen)?.resetsAt]).toEqual(['cancelled', LATER])
})
