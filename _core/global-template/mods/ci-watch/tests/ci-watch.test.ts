import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import type { Watch } from '../types'
import { isPushOrPr, mergedNumber, targetFolder } from '../hooks/command'
import { plainPush } from '../hooks/plain'
import { claimWake, HELP, wakeText } from '../hooks/register'
import { settle } from '../hooks/settle'
import { LONG, moment, type Seen, world } from './world'

const BASE: Watch = { repo: 'o/r', number: 7, headSha: 'a1', startedAt: 0, checks: {}, stablePolls: 0 }
const HOUR = 60 * 60_000
// The default poll interval.
const POLL_MS = 30_000

test('passed only after two quiet polls in a row', () => {
  const first = settle(BASE, { build: 'pass', review: 'pass' }, 1, HOUR, 1)
  expect(first.outcome).toBeUndefined()
  const second = settle(first, { build: 'pass', review: 'skipping' }, 2, HOUR, 1)
  expect(second.outcome).toBe('passed')
})

test('a failure settles only after every check is done, two quiet polls in a row', () => {
  const quiet = settle(BASE, { build: 'pass' }, 1, HOUR, 1)
  expect(settle(quiet, { build: 'pass', late: 'pending' }, 2, HOUR, 1).stablePolls).toBe(0)
  const running = settle(BASE, { build: 'fail', review: 'pending' }, 1, HOUR, 1)
  expect(running.outcome).toBeUndefined()
  const once = settle(running, { build: 'fail', review: 'fail' }, 2, HOUR, 1)
  expect(once.outcome).toBeUndefined()
  const final = settle(once, { build: 'fail', review: 'fail' }, 3, HOUR, 1)
  expect(final.outcome).toBe('failed')
  expect(wakeText(final)).toContain('failed: build, review')
})

test('a check that goes back to pending after every check finished keeps the watch waiting', () => {
  // The routine review ends, then the deep tier it escalated to starts again a few seconds later.
  const running = settle(BASE, { review: 'pass', deep: 'pending' }, 1_000, HOUR, POLL_MS)
  const quiet = settle(running, { review: 'pass', deep: 'pass' }, 31_000, HOUR, POLL_MS)
  expect(quiet.outcome).toBeUndefined()
  const escalated = settle(quiet, { review: 'pass', deep: 'pending' }, 61_000, HOUR, POLL_MS)
  expect(escalated.outcome).toBeUndefined()
  const done = settle(escalated, { review: 'pass', deep: 'fail' }, 91_000, HOUR, POLL_MS)
  expect(settle(done, { review: 'pass', deep: 'fail' }, 121_000, HOUR, POLL_MS).outcome).toBe('failed')
})

test('two quiet polls seconds apart do not settle: the checks must stay quiet a full poll interval', () => {
  const POLL = 60_000
  const first = settle(BASE, { build: 'fail', review: 'fail' }, 1_000, HOUR, POLL)
  const second = settle(first, { build: 'fail', review: 'fail' }, 6_000, HOUR, POLL)
  expect(second.outcome).toBeUndefined()
  // The new commit's runs show up: the quiet time starts over.
  const pushed = settle(second, { build: 'fail', review: 'pending' }, 30_000, HOUR, POLL)
  expect(pushed.quietSince).toBeUndefined()
  const again = settle(pushed, { build: 'pass', review: 'pass' }, 90_000, HOUR, POLL)
  expect(settle(again, { build: 'pass', review: 'pass' }, 120_000, HOUR, POLL).outcome).toBeUndefined()
  expect(settle(again, { build: 'pass', review: 'pass' }, 150_000, HOUR, POLL).outcome).toBe('passed')
})

test('no checks reported is never a pass; the time limit wakes with what is stuck', () => {
  expect(settle(BASE, {}, 1, HOUR, 1).outcome).toBeUndefined()
  const stuck = settle(BASE, { review: 'pending' }, HOUR + 1, HOUR, 1)
  expect(stuck.outcome).toBe('timeout')
  expect(wakeText(stuck)).toContain('review')
})

test('after a /clear the watch keeps polling under the new session id and wakes it', async ($, on) => {
  // The engine stops the ended session's timers at a /clear; the process goes on under a new id. A
  // clock.every hook runs once per period, so a period that waited across the /clear refuses and the
  // interval ends.
  let clears = 0
  on('clock.every', { ms: POLL_MS }, async ($, e, next) => {
    const clearsBefore = clears
    const result = await next(e)
    if (clears !== clearsBefore) throw new Error('the session ended')
    return result
  })
  const { seen, clock } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await clock.advance(POLL_MS)

  clears++
  // The ending session's id holds through session.end; the new one only after it.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  seen.session = 's2'
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  seen.bucket = 'pass'
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)

  const saved = JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s2.json') ?? '{}')
  expect(saved.watches?.[0]?.checks).toEqual({ build: 'pass' })
  expect(saved.watches?.[0]?.outcome).toBe('passed')
})

test('after a reload and a /clear, the instance the reload retired leaves the new id alone', async ($, on) => {
  const { seen } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.files.set(OWNER, 'a-newer-instance')

  // The ending session's id holds through session.end; the new one only after it.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  seen.session = 's2'
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  expect(seen.files.has('C:/Users/me/.claude/mods-data/ci-watch/s2.owner')).toBe(false)
  expect(seen.files.has('C:/Users/me/.claude/mods-data/ci-watch/s2.json')).toBe(false)
})

// Owner names start with when their load ran: one from before this test's load, one from long after.
const EARLIER_PROCESS = '1-earlier'
const NEWER_LOAD = '99999999999999-newer'

test('a resumed session that goes on under its old id is still watched', async ($, on) => {
  const { seen } = world(on)
  seen.isReadable = true
  // The process starts under a fresh id, then carries on under the resumed one, whose owner file
  // names the process that ran it before.
  seen.session = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.files.set(OWNER, EARLIER_PROCESS)
  // The earlier process was watching another PR under that id.
  const earlier = { repo: 'o/r', number: 3, headSha: 'abc', startedAt: 1, checks: {}, stablePolls: 0, id: 'w3' }
  seen.files.set(STATE, JSON.stringify({ watches: [earlier], isTurnRunning: false }))
  seen.session = 's1'
  expect(await $.tool.call({ tool: 'mcp__ci-watch__watch', pr: 7, repo: 'o/r' } as never)).toEqual({
    result: 'Watching o/r#7; you will be woken once its checks settle.',
  })
  expect(seen.files.get(OWNER)).not.toBe(EARLIER_PROCESS)
  const saved = JSON.parse(seen.files.get(STATE) ?? '{}')
  expect(saved.watches.map((w: { number: number }) => w.number).sort()).toEqual([3, 7])
})

test('a load newer than this one keeps a resumed id, whichever claimed it first', async ($, on) => {
  const { seen } = world(on)
  seen.isReadable = true
  seen.session = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  // A hot reload's instance reached the resumed id first.
  seen.files.set(OWNER, NEWER_LOAD)
  seen.session = 's1'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  expect(seen.files.get(OWNER)).toBe(NEWER_LOAD)
  expect(seen.files.has(STATE)).toBe(false)
})

test('a stop right after a resume stops the earlier owner\'s watches too', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.session = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.files.set(OWNER, EARLIER_PROCESS)
  const earlier = { repo: 'o/r', number: 3, headSha: 'abc', startedAt: 1, checks: {}, stablePolls: 0, id: 'w3' }
  seen.files.set(STATE, JSON.stringify({ watches: [earlier], isTurnRunning: false }))
  seen.session = 's1'
  await $.command.run({ command: 'ci-watch', args: 'stop' } as never)
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(JSON.parse(seen.files.get(STATE) ?? '{}').watches).toEqual([])
  expect(seen.prompts).toEqual([])
})

test('a wake the earlier owner held for the same head is still sent once after a resume', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.session = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__ci-watch__watch', pr: 7, repo: 'o/r' } as never)
  // Its checks pass, and the resume lands one poll before they settle.
  seen.bucket = 'pass'
  await clock.advance(POLL_MS)
  const mine = JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/fresh.json') ?? '{}').watches[0]
  seen.files.set(OWNER, EARLIER_PROCESS)
  const held = { ...PENDING_WATCH, headSha: mine.headSha }
  seen.files.set(STATE, JSON.stringify({ watches: [held], isTurnRunning: false }))
  seen.session = 's1'
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.filter(p => p.includes('o/r#7'))).toHaveLength(1)
})

test('a takeover by the poll timer keeps both its own watch and the earlier owner\'s', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.session = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.files.set(OWNER, EARLIER_PROCESS)
  const earlier = { repo: 'o/r', number: 3, headSha: 'abc', startedAt: 1, checks: {}, stablePolls: 0, id: 'w3' }
  seen.files.set(STATE, JSON.stringify({ watches: [earlier], isTurnRunning: false }))
  seen.session = 's1'
  await clock.advance(POLL_MS)
  const saved = JSON.parse(seen.files.get(STATE) ?? '{}')
  expect(saved.watches).toHaveLength(2)
  expect(saved.watches.some((w: { number: number }) => w.number === 3)).toBe(true)
})

test('a /clear that lands while a reload is still starting keeps the saved watches', async ($, on) => {
  const { seen } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  seen.isReadable = true
  seen.files.set(STATE, JSON.stringify({ watches: [{ ...BASE, id: 'w1' }], isTurnRunning: false }))
  // The reload's start is inside its first folder make when the /clear comes; the id moves after it.
  let ended: Promise<unknown> | undefined
  seen.duringMkdir = () => {
    seen.duringMkdir = undefined
    ended = $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never).then(() => {
      seen.session = 's2'
    })
  }
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  await ended
  await $.turn.start({ turnId: 't2', prompt: 'work' } as never)
  const saved = JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s2.json') ?? '{}')
  expect(saved.watches?.map((w: Watch) => w.number)).toEqual([7])
})

test('a reload with no hook yet when a /clear comes takes the new id at its first hook', async ($, on) => {
  const { seen } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  seen.isReadable = true
  // The older instance owns the session and has saved its watch.
  seen.files.set(OWNER, 'an-older-instance')
  seen.files.set(STATE, JSON.stringify({ watches: [{ ...BASE, id: 'w1' }], isTurnRunning: false }))
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  seen.session = 's2'
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  const saved = JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s2.json') ?? '{}')
  expect(saved.watches?.map((w: Watch) => w.number)).toEqual([7])
})

test('a push starts a watch and the session is woken once when it passes', async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)

  const saved = JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s1.json') ?? '{}')
  expect(saved.watches?.[0]?.number).toBe(7)

  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  seen.bucket = 'pass'
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('o/r#7: all 1 checks settled')
  await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
})

for (const state of ['CLOSED', 'MERGED']) {
  test(`a push on a branch whose only PR is ${state} starts no watch`, async ($, on) => {
    const { seen } = world(on)
    seen.prState = state
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
    const saved = JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s1.json') ?? '{}')
    expect(saved.watches ?? []).toEqual([])
  })
}

test('a PR with no check in a repo with no workflows wakes once after the grace time: no CI', LONG, async ($, on) => {
  const { seen, clock } = world(on)
  Object.assign(seen, { workflows: 0, isCheckless: true, isReadable: true })
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 25; poll++) await clock.advance(POLL_MS)
  expect(seen.ghCalls.filter(call => call.includes('/actions/workflows')).length).toBe(1)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('o/r#7: the repo runs no CI workflows')
  expect(seen.prompts[0]).not.toContain('Checks finished')
  await clock.advance(HOUR)
  expect(seen.prompts.length).toBe(1)
})

test('checks from outside Actions are watched in a repo with no workflows, as in any other', async ($, on) => {
  const { seen, clock } = world(on)
  seen.workflows = 0
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 25; poll++) await clock.advance(POLL_MS)
  seen.bucket = 'pass'
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('o/r#7: all 1 checks settled')
})

test('failed reads after the grace time never drop a watch whose checks came from outside Actions', async ($, on) => {
  const { seen, clock } = world(on)
  seen.workflows = 0
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await clock.advance(POLL_MS)
  seen.isChecksDown = true
  for (let poll = 0; poll < 25; poll++) await clock.advance(POLL_MS)
  seen.isChecksDown = false
  seen.bucket = 'pass'
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('o/r#7: all 1 checks settled')
})

test('a PR still with no check where workflows exist keeps its watch until the time limit', LONG, async ($, on) => {
  const { seen, clock } = world(on)
  seen.isCheckless = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await clock.advance(HOUR + 2 * POLL_MS)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('still pending after the time limit')
})

test('a push that moves no commit keeps the settled watch: no second wake', async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  // "Everything up-to-date": the head is the same commit.
  await $.tool.call({ tool: 'Bash', command: 'git push --tags' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  // Asked by name, the same head is watched again.
  await $.tool.call({ tool: 'mcp__ci-watch__watch', pr: 7, repo: 'o/r' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(2)
})

test('a push GitHub has not seen yet restarts the settled watch once the new head shows', async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'fail'
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  // The fix is pushed, but GitHub still names the old commit when the push asks.
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.head = 'b2'
  seen.bucket = 'pending'
  await clock.advance(POLL_MS)
  const saved = JSON.parse(seen.files.get(STATE) ?? '{}')
  expect(saved.watches?.[0]?.headSha).toBe('b2')
  seen.bucket = 'pass'
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(2)
  expect(seen.prompts[1]).toContain('with no failure')
})

const OWNER = 'C:/Users/me/.claude/mods-data/ci-watch/s1.owner'

test('an instance a newer load has replaced stops polling and never wakes the session', async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.isReadable = true
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  expect(seen.files.get(OWNER)).toBeTruthy()
  // A hot reload: the newer instance names itself in the owner file.
  seen.files.set(OWNER, 'a-newer-instance')
  seen.bucket = 'fail'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  // Its hooks pass through too: a push starts no watch here.
  const before = seen.files.get(STATE)
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/y' } as never)
  expect(seen.files.get(STATE)).toBe(before)
})

test('a call that lands while a fresh load is still claiming the session is answered by it', async ($, on) => {
  const { seen } = world(on)
  seen.isReadable = true
  seen.files.set(OWNER, 'an-older-instance')
  // A hot reload runs the new load's start beside the model's next call, which lands mid-claim (the
  // claim makes its folder first): the call waits for the claim instead of reading the older name. The
  // folder make holds the claim back until the call is answered, or a moment if the call waits for it.
  let call: Promise<unknown> | undefined
  seen.duringMkdir = () => {
    seen.duringMkdir = undefined
    call = $.tool.call({ tool: 'mcp__ci-watch__watch', pr: 7, repo: 'o/r' } as never)
    return Promise.race([call, moment()])
  }
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  expect(await call).toEqual({ result: 'Watching o/r#7; you will be woken once its checks settle.' })
  expect(seen.files.get(OWNER)).not.toBe('an-older-instance')
})

test('a watch whose save failed is kept from memory and still wakes the session', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.files.set('C:/Users/me/.claude/mods-data/ci-watch/s1.json', JSON.stringify({ watches: [] }))
  seen.isWriteDown = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  for (let i = 0; i < 4; i++) await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('o/r#7: all 1 checks settled')
})

test('watches stopped while saving fails stay stopped, and the save is tried again', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.isWriteDown = true
  await $.command.run({ command: 'ci-watch', args: 'stop' } as never)
  seen.bucket = 'fail'
  for (let i = 0; i < 4; i++) await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  seen.isWriteDown = false
  await clock.advance(POLL_MS)
  expect(JSON.parse(seen.files.get(STATE) ?? '{}').watches).toEqual([])
})

test("other sessions' old files are swept once per load, never this session's", async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git status' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  expect(seen.order.filter(step => step.startsWith('sweep'))).toEqual([
    'sweep C:/Users/me/.claude/mods-data/ci-watch s1 2',
  ])
})

test('the data folder is made before the first save, and a failed save never fails the push', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  expect(seen.order[0]).toBe('mkdir C:/Users/me/.claude/mods-data/ci-watch')
  expect(seen.order.slice(1)).toContain('write C:/Users/me/.claude/mods-data/ci-watch/s1.json')

  seen.isWriteDown = true
  const pushed = await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  expect(pushed.isError ?? false).toBe(false)
})

const STATE = 'C:/Users/me/.claude/mods-data/ci-watch/s1.json'

// What another live instance (left running by a hot reload) writes once it has woken the session.
function otherInstanceRecords(seen: Seen, change: Partial<Watch>) {
  const saved = JSON.parse(seen.files.get(STATE) ?? '{}') as { watches: Watch[] }
  seen.files.set(STATE, JSON.stringify({ watches: saved.watches.map(w => ({ ...w, ...change })) }))
}

test('a stop made while a poll waits on gh is not undone by that poll', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'fail'
  // The stop finishes while the poll's gh call is still out.
  seen.duringChecks = () => {
    seen.duringChecks = undefined
    return $.command.run({ command: 'ci-watch', args: 'stop' } as never)
  }
  await clock.advance(POLL_MS)
  for (let i = 0; i < 4; i++) await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  expect(JSON.parse(seen.files.get(STATE) ?? '{}').watches).toEqual([])
})

test('a watch started while a poll reads the saved file is kept by that poll', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.duringStateRead = () => {
    seen.duringStateRead = undefined
    return $.tool.call({ tool: 'mcp__ci-watch__watch', pr: 8, repo: 'o/r' } as never)
  }
  await clock.advance(POLL_MS)
  const saved = JSON.parse(seen.files.get(STATE) ?? '{}') as { watches: Watch[] }
  expect(saved.watches.map(w => w.number).sort()).toEqual([7, 8])
})

test('a resume during a poll still wakes the session once and keeps both watches', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.session = 'fresh'
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  // The first poll sees the checks done; the next one settles them, and the resume lands inside it.
  await clock.advance(POLL_MS)
  seen.duringChecks = () => {
    seen.duringChecks = undefined
    seen.files.set(OWNER, EARLIER_PROCESS)
    const earlier = { repo: 'o/r', number: 3, headSha: 'abc', startedAt: 1, checks: {}, stablePolls: 0, id: 'w3' }
    seen.files.set(STATE, JSON.stringify({ watches: [earlier], isTurnRunning: false }))
    seen.session = 's1'
  }
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  // This load's own PR wakes once; the earlier owner's PR is kept and polled with it.
  expect(seen.prompts.filter(p => p.includes('o/r#7'))).toHaveLength(1)
  expect(seen.prompts.filter(p => p.includes('o/r#3'))).toHaveLength(1)
})

test('a poll in flight when a newer load takes over neither saves nor wakes', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  await clock.advance(POLL_MS)
  const before = seen.files.get(STATE)
  // The newer load claims the owner file while this poll waits on gh.
  seen.duringChecks = () => {
    seen.duringChecks = undefined
    seen.files.set(OWNER, 'a-newer-instance')
  }
  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  expect(seen.files.get(STATE)).toBe(before)
})

test('a watch started while a poll waits on gh is kept by that poll', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.duringChecks = () => {
    seen.duringChecks = undefined
    return $.tool.call({ tool: 'mcp__ci-watch__watch', pr: 8, repo: 'o/r' } as never)
  }
  await clock.advance(POLL_MS)
  const saved = JSON.parse(seen.files.get(STATE) ?? '{}') as { watches: Watch[] }
  expect(saved.watches.map(w => w.number).sort()).toEqual([7, 8])
})

test('a settlement another instance woke the session for during the gh calls is not sent again', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  await clock.advance(POLL_MS)
  seen.duringChecks = () => otherInstanceRecords(seen, { outcome: 'passed', settledAt: 1 })
  await clock.advance(POLL_MS)

  expect(seen.prompts).toEqual([])
})

test('a failure wakes the session once, after every check stays done for a full poll', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'fail'
  seen.rows = [{ name: 'review', bucket: 'pending' }]
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])

  // Done, then quiet for a full poll: a check that went back to pending in between would hold it.
  seen.rows = [{ name: 'review', bucket: 'pass' }]
  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('all checks settled; failed: build')
})

test('a failed checks read is not a quiet poll: stale results never settle a watch', async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  await clock.advance(POLL_MS)
  seen.isChecksDown = true
  await clock.advance(POLL_MS)
  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])

  seen.isChecksDown = false
  await clock.advance(POLL_MS)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('o/r#7: all 1 checks settled')
})

test('each settled watch is claimed for one wake per process', () => {
  const watch: Watch = { ...BASE, id: 'claim-test', outcome: 'passed', settledAt: 1 }
  expect(claimWake(watch)).toBe(true)
  expect(claimWake({ ...watch })).toBe(false)
  expect(claimWake({ ...watch, headSha: 'b2' })).toBe(true)
  expect(claimWake({ ...watch, id: 'claim-test-restarted' })).toBe(true)
})

test('a merge drops the watch only once GitHub says the PR is merged', async ($, on) => {
  const { seen } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  const watched = () => (JSON.parse(seen.files.get(STATE) ?? '{}') as { watches: Watch[] }).watches.map(w => w.number)

  // `--auto` only queues the merge: the PR is still open, so the watch still wakes the session.
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 7 --auto --merge' } as never)
  expect(watched()).toEqual([7])

  seen.prState = 'MERGED'
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 7 --merge' } as never)
  expect(watched()).toEqual([])
})

// The live session merged one PR and pushed the next branch in one command (2026-10-12): the push used to go
// unwatched, since only one of the two was looked at.
test('one command that merges a PR and pushes the next branch forgets the one and watches the other', async ($, on) => {
  const { seen } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  const watched = () => (JSON.parse(seen.files.get(STATE) ?? '{}') as { watches: Watch[] }).watches.map(w => w.number)
  expect(watched()).toEqual([7])

  seen.mergedPrs = [7]
  seen.branchPr = 8
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 7 --merge; git push origin feature/y' } as never)
  expect(watched()).toEqual([8])
})

// An open PR is unfinished work: its settled watch stays on the row, however long ago it settled, until
// the PR is merged or closed.
test('a settled watch stays until its PR is merged or closed, not for a set time', LONG, async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.bucket = 'fail'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  const watched = () => (JSON.parse(seen.files.get(STATE) ?? '{}') as { watches: Watch[] }).watches
  for (let i = 0; i < 6; i++) await clock.advance(30_000)
  expect(watched().map(w => w.outcome)).toEqual(['failed'])
  await clock.advance(3 * HOUR)
  for (let i = 0; i < 3; i++) await clock.advance(30_000)
  expect(watched().map(w => [w.number, w.outcome])).toEqual([[7, 'failed']])
  // A long-settled watch asks GitHub every ten minutes, so the close shows within that.
  seen.prState = 'CLOSED'
  await clock.advance(10 * 60_000 + POLL_MS)
  expect(watched()).toEqual([])
})

// Past the hour after this session's push, a new head is someone else's: the row follows it, no wake.
test("a head pushed long after the session's own push updates the row and wakes no one", LONG, async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.bucket = 'fail'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(1)
  await clock.advance(2 * HOUR)
  seen.head = 'b2'
  seen.bucket = 'pass'
  await clock.advance(10 * 60_000 + 4 * POLL_MS)
  const [watch] = (JSON.parse(seen.files.get(STATE) ?? '{}') as { watches: Watch[] }).watches
  expect([watch?.headSha, watch?.outcome, watch?.isSilent]).toEqual(['b2', 'passed', true])
  expect(seen.prompts).toHaveLength(1)
})

// The session's own push hours later still wakes it, even when GitHub names the new commit only later.
test('an own push hours later wakes the session for its new head', LONG, async ($, on) => {
  const { seen, clock } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.bucket = 'fail'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  await clock.advance(2 * HOUR)
  // The red round asks for a step back: the fix is pushed after the research.
  for (const query of ['a', 'b', 'c', 'd', 'e']) await $.tool.call({ tool: 'WebSearch', query } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.head = 'b2'
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(2)
  expect(seen.prompts[1]).toContain('with no failure')
})

// A silent watch still running when the session pushes becomes the session's own again.
test('an own push onto a silent watch still running wakes the session', LONG, async ($, on) => {
  const { seen, clock } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.bucket = 'fail'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  await clock.advance(2 * HOUR)
  // The red round asks for a step back: the fix is pushed after the research.
  for (const query of ['a', 'b', 'c', 'd', 'e']) await $.tool.call({ tool: 'WebSearch', query } as never)
  seen.head = 'b2'
  seen.bucket = 'pending'
  await clock.advance(10 * 60_000 + 2 * POLL_MS)
  // GitHub still names `b2` when the push asks; `b3` shows a poll later.
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.head = 'b3'
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(2)
  expect(seen.prompts[1]).toContain('with no failure')
})

// A running watch whose head moves past the hour after the session's push follows someone else's commit.
test("a head that moves past the hour onto a running watch is someone else's: no wake", async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await clock.advance(50 * 60_000)
  seen.head = 'b2'
  await clock.advance(15 * 60_000)
  seen.head = 'b3'
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(0)
})

// A running watch saved by the version before pushes were stamped: its first head move keeps the push's
// time as the stamp, so a second move, past the hour after that push, is still someone else's.
test("a watch saved with no push stamp keeps its push time across a head move", async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  const unstamped: Watch = { repo: 'o/r', number: 7, headSha: 'a1', startedAt: 1_000, checks: {}, stablePolls: 0 }
  seen.files.set(STATE, JSON.stringify({ watches: [unstamped] }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(50 * 60_000)
  seen.head = 'b2'
  await clock.advance(50 * 60_000)
  seen.head = 'b3'
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(0)
})

// The session pushes the head a silent watch (someone else's commit) is running on, while a poll reads
// that watch's checks: the push makes the watch the session's own, so its settlement wakes the session.
// (The push finds the watch only after its last wait, so no poll can swap the object between its lookup
// and its stamp; the test kit cannot pause inside the clock read to show the old window.)
test("a same-head push made while a poll reads a silent watch's checks makes it the session's own", LONG, async (
  $,
  on,
) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.bucket = 'pass'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(1)
  await clock.advance(2 * HOUR)
  // Someone else's commit: the watch follows it silently.
  seen.head = 'b2'
  seen.bucket = 'pending'
  while (!seen.ghCalls.some(call => call.includes('state,headRefOid'))) await clock.advance(POLL_MS)
  await clock.advance(10 * 60_000)
  // The push's own PR lookup (the poll's lookups name other fields).
  const views = () => seen.ghCalls.filter(call => call.includes('number,url,headRefOid')).length
  // Inside the poll's checks read: the push starts beside it and gets as far as its own PR lookup.
  seen.duringChecks = async () => {
    seen.duringChecks = undefined
    const before = views()
    void $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
    for (let tries = 0; views() === before && tries < 100; tries++) await moment(0)
    expect(views()).toBeGreaterThan(before)
  }
  while (seen.duringChecks) await clock.advance(POLL_MS)
  seen.bucket = 'pass'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(2)
})

// A push made while a poll reads the saved file stays the session's own: the poll does not undo its mark.
test('an own push made mid-poll keeps the session its wake', LONG, async ($, on) => {
  const { seen, clock } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.bucket = 'fail'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  await clock.advance(2 * HOUR)
  // The red round asks for a step back: the fix is pushed after the research.
  for (const query of ['a', 'b', 'c', 'd', 'e']) await $.tool.call({ tool: 'WebSearch', query } as never)
  // Wait for a poll that asks GitHub about the PR, so the next such poll is ten minutes on.
  seen.ghCalls = []
  while (!seen.ghCalls.some(call => call.includes('state,headRefOid'))) await clock.advance(POLL_MS)
  await clock.advance(10 * 60_000 - 2 * POLL_MS)
  // In that poll, after it read the saved file: the session pushes, and GitHub names the new head at once.
  seen.duringStateRead = async () => {
    seen.duringStateRead = undefined
    await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
    seen.head = 'b2'
    seen.bucket = 'pass'
  }
  for (let poll = 0; poll < 6; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(2)
})

// A push that leaves the head where it was (nothing new to send, or GitHub still naming the old head),
// made while the poll that settles the watch waits on gh: the settlement still wakes the session once.
test('a same-head push made while a poll settles the watch keeps its wake', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  seen.duringChecks = () => {
    seen.duringChecks = undefined
    return $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  }
  await clock.advance(POLL_MS)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(1)
})

// The same push, landing later in that poll: while it reads the saved file again right before waking.
test('a same-head push made while the settling poll checks the file before waking keeps its wake', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  // The poll reads the file once at its start, and once more before it wakes.
  let reads = 0
  seen.duringStateRead = () => {
    if (++reads < 2) return undefined
    seen.duringStateRead = undefined
    return $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  }
  await clock.advance(POLL_MS)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  expect(reads).toBe(2)
  expect(seen.prompts).toHaveLength(1)
})

test('a watch settled long ago asks GitHub about its PR every ten minutes, not every poll', LONG, async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.bucket = 'fail'
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  for (let poll = 0; poll < 3; poll++) await clock.advance(POLL_MS)
  await clock.advance(2 * HOUR)
  seen.ghCalls = []
  await clock.advance(HOUR)
  const rechecks = seen.ghCalls.filter(call => call.includes('state,headRefOid'))
  expect(rechecks.length).toBeGreaterThanOrEqual(5)
  expect(rechecks.length).toBeLessThanOrEqual(7)
})

test('a merge names its PR, or 0 for the branch PR; other commands are not merges', () => {
  expect(mergedNumber('gh pr merge 1278 --merge --delete-branch')).toBe(1278)
  // A word starting with `#` is a comment to the shell, so gh merges the branch's PR.
  expect(mergedNumber('gh pr merge --merge #42')).toBe(0)
  expect(mergedNumber('gh pr merge --merge --delete-branch')).toBe(0)
  expect(mergedNumber('gh pr view 1278 --json mergeable')).toBeUndefined()
  expect(mergedNumber('git merge origin/develop')).toBeUndefined()
  expect(mergedNumber('gh -R o/r pr merge 9 --merge')).toBe(9)
  expect(mergedNumber('git commit -m "docs: how gh pr merge works"')).toBeUndefined()
  expect(mergedNumber("gh pr comment 5 --body 'run gh pr merge 3 after'")).toBeUndefined()
})

test('a push or a new PR is the subcommand, never words inside a message', () => {
  expect(isPushOrPr('git push origin feature/x')).toBe(true)
  expect(isPushOrPr('git -C "C:/repo wt" push -u origin feature/x')).toBe(true)
  expect(isPushOrPr('git add -u && git commit -m "fix: x" && git push')).toBe(true)
  expect(isPushOrPr('gh pr create --base develop --title "t" --body-file b.md')).toBe(true)
  expect(isPushOrPr('gh -R o/r pr create -t t -b b')).toBe(true)
  expect(isPushOrPr('git commit -m "docs: explain the push guard"')).toBe(false)
  expect(isPushOrPr("gh pr comment 5 --body 'create the gh pr create docs'")).toBe(false)
  expect(isPushOrPr("git commit -F - <<'EOF'\nfix: then git push it\nEOF")).toBe(false)
  expect(isPushOrPr('git log --oneline origin/x..HEAD')).toBe(false)
  // An option's value is never the subcommand.
  expect(isPushOrPr('git -c push.default=current fetch')).toBe(false)
  expect(isPushOrPr('git -c push.default=current --no-pager push')).toBe(true)
  // A redirect glued on, or an option value built at run time, still reads as the push it is.
  expect(isPushOrPr('git push>push.log 2>&1')).toBe(true)
  expect(isPushOrPr('git push>$null', true)).toBe(true)
  expect(isPushOrPr('git -C ${REPO} push origin HEAD')).toBe(true)
  expect(isPushOrPr('git -C $(pwd) push')).toBe(true)
  // A here-string feeds one word: the lines after it are still commands.
  expect(isPushOrPr('git commit -F - <<< fixup\ngit push')).toBe(true)
  expect(isPushOrPr('git commit -F - <<<"fixup"\ngit push')).toBe(true)
  expect(mergedNumber('git commit -F - <<< fixup\ngh pr merge 7 --merge')).toBe(7)
  // A `<<WORD` inside a message opens no here-doc; a real one, quoted delimiter and all, still does.
  expect(isPushOrPr('git commit -m "pipe it with <<EOF later"\ngit push')).toBe(true)
  expect(isPushOrPr("git commit -F - <<'EOF'\nthen git push\nEOF")).toBe(false)
  // An apostrophe in a comment or after an escape opens no quote; a quote spanning lines, or a shift,
  // opens no here-doc; a body's own quotes stay text.
  expect(isPushOrPr("# don't skip the hooks\ngit commit -m \"$(cat <<'EOF'\nfix: x\nEOF\n)\"\ngit push")).toBe(true)
  expect(isPushOrPr("echo it\\'s; git push")).toBe(true)
  expect(isPushOrPr("# don't\ngit push", true)).toBe(true)
  expect(isPushOrPr('gh pr comment 5 --body "notes\nrun cat <<EOF here"\ngit push')).toBe(true)
  expect(isPushOrPr('echo $((1<<n))\ngit push')).toBe(true)
  expect(isPushOrPr("cat > notes.md <<\\EOF\nDon't merge yet\nEOF\ngit push")).toBe(true)
  expect(isPushOrPr("cat > notes.md <<\\EOF\ngit push\nEOF")).toBe(false)
  expect(isPushOrPr('echo "$( (( n = a<<b )) )"\ngit push')).toBe(true)
  // `((` that closes on `) …` with no second `)` is a subshell in a subshell, not arithmetic.
  expect(isPushOrPr('((cd sub); git push)')).toBe(true)
  expect(isPushOrPr('$((cd sub); git push)')).toBe(true)
  expect(isPushOrPr('echo "$((cd a); echo ")")"\ngit push')).toBe(true)
  expect(isPushOrPr('echo "$( ((echo "("); echo) )"\ngit push')).toBe(true)
  // Real arithmetic stays arithmetic: read as a subshell, `<<b` would open a here-doc.
  expect(isPushOrPr('(( n = a<<b ))\ngit push')).toBe(true)
  expect(isPushOrPr("git commit -F - <<'EOF'\nfix: the \"quoted\" word\nEOF\ngit push")).toBe(true)
  expect(isPushOrPr("@'\nsee <<EOF\n'@ | Out-File n.md\ngit push", true)).toBe(true)
  expect(isPushOrPr("@'\ngit push\n'@ | Out-File n.md", true)).toBe(false)
  // A long run of options answers at once.
  expect(isPushOrPr(`git${' --x'.repeat(200)} log`)).toBe(false)
  // Each shell's own escape: a backtick escapes nothing in Bash, a backslash nothing in PowerShell.
  const twoMessages = 'git commit -m "docs(ci): describe `ci-watch`" -m "The mod watches after git push."'
  expect(isPushOrPr(twoMessages)).toBe(false)
  expect(isPushOrPr('git commit -m "a `"quoted`" git push word"', true)).toBe(false)
  expect(isPushOrPr('git commit -m "C:\\dir\\" -m "then git push it"', true)).toBe(false)
  expect(isPushOrPr('git commit -m "C:\\dir\\" ; git push', true)).toBe(true)
})

test('a plain commit or push is read word by word, and anything else is not plain', () => {
  const cases: [string, boolean | null][] = [
    ['git commit -m x', false], ['git commit -m "cd elsewhere; git -C x" && git push -u origin y', true],
    ["git commit -m 'a' 'b'c", null], ['git commit -m a\\ b', null], ['cd a && git commit -m x', null],
    ['git -C a commit -m x', null], ['git push origin HEAD:x', null], ['git push --all', null],
    ['git commit -m x &', null], ['git commit -m x\r', null], ['git status', null], ['', null],
    ['git add a.md b.json && git commit -q --no-edit && git push -q && git log --oneline -1', true],
    ['git status && git diff --stat && git commit -am x', false], ['git add -A && git status', null],
    ['git stash && git commit -m x', null], ['git log --output=x && git commit -m y', null],
    ["git show '--outp=.git/config' && git push", null], ['git log --oneline -1 && git commit -m y', false],
    ['git commit -m "C:\\dir\\x" && git push', true], ['git commit -m "a\\" && git push', null],
    ['git commit -m "a\\\\b" && git push', null],
  ]
  for (const [command, isPush] of cases) expect([command, plainPush(command)]).toEqual([command, isPush])
})

test('a push in another folder is looked up there', () => {
  expect(targetFolder('git -C "C:/repo wt" push -u origin feature/x', true)).toBe('C:/repo wt')
  expect(targetFolder('cd ../wt-ci && git push', true)).toBe('../wt-ci')
  expect(targetFolder("Set-Location 'D:/wt'; git push", true)).toBe('D:/wt')
  expect(targetFolder('git -C /c/Users/me/wt push -q', true)).toBe('c:/Users/me/wt')
  expect(targetFolder('git push -u origin feature/x', true)).toBeUndefined()
  // A `cd` on a line of its own, and every `cd` before the push, in order; none after it.
  expect(targetFolder('cd ../wt-ci\ngit push -u origin feature/x', true)).toBe('../wt-ci')
  expect(targetFolder('cd a; cd b; git push', true)).toBe('a/b')
  expect(targetFolder('cd a\ncd /c/wt\ngit push', true)).toBe('c:/wt')
  expect(targetFolder('git push && cd ../other', true)).toBeUndefined()
  // Words inside a message or a here-doc steer nothing; a `-C` on another statement is not the push's.
  expect(targetFolder('git commit -m "fix: git push hook"\ncd ../wt\ngit push', true)).toBe('../wt')
  expect(targetFolder('git commit -m "see git -C x"\ncd ../wt\ngit push', true)).toBe('../wt')
  expect(targetFolder('git -C other status; cd wt; git push', true)).toBe('wt')
  expect(targetFolder('git commit -m "fix; cd foo" && git push', true)).toBeUndefined()
  expect(targetFolder("git commit -F - <<'EOF'\ncd elsewhere\nEOF\ngit push", true)).toBeUndefined()
  expect(targetFolder("Set-Location 'D:/a b'; git push", true, true)).toBe('D:/a b')
  // Elsewhere a one-letter top folder is real.
  expect(targetFolder('git -C /u/me/wt push -q', false)).toBe('/u/me/wt')
})

test('/ci-watch shows its verbs in the menu, and help or an unknown verb lists them', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  expect(seen.commands).toEqual([{ name: 'ci-watch', argumentHint: '[help | settings | set | stop | phone | rounds]' }])
  for (const args of ['help', 'stopp']) {
    const answer = await $.command.run({ command: 'ci-watch', args } as never)
    expect(answer).toEqual(expect.objectContaining({ text: HELP }))
  }
})

test('/ci-watch answers in the row words, and phone adds each check and the link', async ($, on) => {
  const { seen, clock } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  const ask = async (args: string) =>
    ((await $.command.run({ command: 'ci-watch', args } as never)) as { text: string }).text.split('\n')
  expect(await ask('phone')).toEqual(['No PR is being watched.', '/ci-watch help for more'])
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.rows = [
    { name: 'review', bucket: 'pass' },
    { name: 'build', bucket: 'pending' },
  ]
  await clock.advance(POLL_MS)
  // A count of finished checks, never of passed ones under the word "done".
  // The round its head is, as the row names it: the first one on this PR.
  expect(await ask('')).toEqual(['⏳ PR 7 · round 1 · 1/2 done (o/r)'])
  // The checks in the row's own order, which is the order they were first seen.
  const phone = await ask('phone')
  expect(phone[0]).toBe('⏳ PR 7 · round 1 · 1/2 done')
  expect(phone.slice(1, 3).sort()).toEqual(['   ⏳ build', '   ✅ review'])
  expect(phone.slice(3)).toEqual(['   https://github.com/o/r/pull/7', '/ci-watch help for more'])
})

test('a bare /ci-watch typed over Remote Control answers with the phone text', async ($, on) => {
  world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  const bridge = { command: 'ci-watch', args: '', origin: { kind: 'bridge' } }
  const answer = (await $.command.run(bridge as never)) as { text: string }
  expect(answer.text.split('\n')).toEqual(['No PR is being watched.', '/ci-watch help for more'])
})

const stop = ($: Engine) => $.command.run({ command: 'ci-watch', args: 'stop' } as never)
const CASES: [string, (seen: Seen, $: Engine) => unknown, number][] = [
  ['still current, it wakes the session once the turn ends', () => undefined, 1],
  ['merged by the turn meanwhile, it wakes nothing', seen => void (seen.prState = 'MERGED'), 0],
  ['moved on to a new commit by the turn, it wakes nothing for the old one', seen => void (seen.head = 'b2'), 0],
  ['stopped by the person meanwhile, it wakes nothing', (_, $) => stop($), 0],
]
for (const [label, during, wakes] of CASES) {
  test(`a wake that settles mid-turn waits for the turn's end; ${label}`, async ($, on) => {
    const { seen, clock } = world(on)
    on('turn.start', ($, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
    await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
    seen.bucket = 'pass'
    await clock.advance(POLL_MS)
    await clock.advance(POLL_MS)
    await clock.advance(POLL_MS)
    expect(seen.prompts).toEqual([])
    await during(seen, $)
    await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
    // Sent by the first poll after the turn ends.
    await clock.advance(POLL_MS)
    expect(seen.prompts.filter(text => text.includes('o/r#7: all 1 checks settled'))).toHaveLength(wakes)
  })
}

// A reload mid-turn: the turn started in the old module, and the new one first runs at the turn's end
// (or at a tool call inside it). The wake the old module held is in the saved file, marked pending.
const PENDING_WATCH: Watch = {
  repo: 'o/r',
  number: 7,
  headSha: 'a1',
  startedAt: 0,
  checks: { build: 'pass' },
  stablePolls: 2,
  outcome: 'passed',
  settledAt: 1,
  id: 'w1',
  wakePending: true,
}
type Clock = { advance: (ms: number) => Promise<unknown> }
// Each start returns the notes its tool result carried into the turn, and how many it should carry.
const RELOAD_STARTS: [string, (clock: Clock, $: Engine) => Promise<string[]>, number][] = [
  ['at the turn end, sent as a wake', async () => [], 0],
  [
    'at a tool call inside the turn, carried on its result',
    async (clock, $) => {
      const result = (await $.tool.call({ tool: 'Bash', command: 'git status' } as never)) as { context?: string[] }
      await clock.advance(POLL_MS)
      return result.context ?? []
    },
    1,
  ],
]
for (const [label, first, noteCount] of RELOAD_STARTS) {
  test(`a wake held by the module before a reload reaches the session once, first run ${label}`, async (
    $,
    on,
  ) => {
    const { seen, clock } = world(on)
    seen.isReadable = true
    on('turn.complete', () => ({ text: '' }))
    seen.files.set(STATE, JSON.stringify({ watches: [PENDING_WATCH], isTurnRunning: true }))
    const notes = await first(clock, $)
    expect([seen.prompts, notes.length]).toEqual([[], noteCount])
    await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
    // Never sent from the turn's end itself: by the first poll after it.
    await clock.advance(1)
    expect(seen.prompts).toEqual([])
    await clock.advance(POLL_MS)
    for (let i = 0; i < 3; i++) await clock.advance(POLL_MS)
    const delivered = [...seen.prompts, ...notes].filter(text => text.includes('o/r#7: all 1 checks settled'))
    expect(delivered).toHaveLength(1)
    expect(JSON.parse(seen.files.get(STATE) ?? '{}').watches[0].wakePending).toBeUndefined()
  })
}

test('a session that ended mid-turn does not hold its wakes after a new start', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.files.set(STATE, JSON.stringify({ watches: [PENDING_WATCH], isTurnRunning: true }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(POLL_MS)
  expect(seen.prompts.filter(text => text.includes('o/r#7: all 1 checks settled'))).toHaveLength(1)
})

test('a refused wake is saved as pending and sent by the next poll', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.refusals = 1
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  for (let i = 0; i < 5 && seen.refusals; i++) await clock.advance(POLL_MS)
  expect([seen.refusals, seen.prompts]).toEqual([0, []])
  expect(JSON.parse(seen.files.get(STATE) ?? '{}').watches[0].wakePending).toBe(true)
  await clock.advance(POLL_MS)
  expect(seen.prompts.filter(text => text.includes('o/r#7: all 1 checks settled'))).toHaveLength(1)
  await clock.advance(POLL_MS)
  expect(seen.prompts).toHaveLength(1)
})

test('a wake refused three times is not tried again', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.refusals = 10
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  seen.bucket = 'pass'
  for (let i = 0; i < 8; i++) await clock.advance(POLL_MS)
  expect([seen.refusals, seen.prompts]).toEqual([7, []])
  expect(JSON.parse(seen.files.get(STATE) ?? '{}').watches[0].wakePending).toBeUndefined()
})

test('a newer load that takes over while a tool runs keeps the note and the file', async ($, on) => {
  const { seen } = world(on)
  seen.isReadable = true
  seen.files.set(STATE, JSON.stringify({ watches: [PENDING_WATCH], isTurnRunning: true }))
  on('tool.call', { tool: 'Read' }, () => {
    seen.files.set(OWNER, 'a-newer-instance')
    return { result: {} as never }
  })
  const before = seen.files.get(STATE)
  const read = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as { context?: string[] }
  expect(read.context ?? []).toEqual([])
  expect(seen.files.get(STATE)).toBe(before)
})

test('checks that finish mid-turn reach the turn on its next tool result, once', async ($, on) => {
  const { seen, clock } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', { tool: 'Read' }, () => ({ result: {} as never }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  seen.bucket = 'pass'
  for (let i = 0; i < 3; i++) await clock.advance(POLL_MS)
  const read = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as { context?: string[] }
  expect(read.context?.some(text => text.includes('o/r#7: all 1 checks settled'))).toBe(true)
  const again = (await $.tool.call({ tool: 'Read', file_path: 'b' } as never)) as { context?: string[] }
  expect(again.context ?? []).toEqual([])
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
  await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
})

// Since Claude Code 2.1.299 a subagent's turn fires turn.start too, with no turn.complete for main after it.
test("a subagent's turn after main's turn ended does not hold the wake", async ($, on) => {
  const { seen, clock } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
  await $.turn.start({ turnId: 't2', prompt: '', agentId: 'a1' } as never)
  seen.bucket = 'pass'
  for (let i = 0; i < 4; i++) await clock.advance(POLL_MS)
  expect(seen.prompts.some(text => text.includes('o/r#7: all 1 checks settled'))).toBe(true)
})

test("a subagent's turn ending mid-turn keeps the wake on main's next tool result", async ($, on) => {
  const { seen, clock } = world(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', { tool: 'Read' }, () => ({ result: {} as never }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await $.turn.start({ turnId: 't1', prompt: 'work' } as never)
  await $.turn.start({ turnId: 's1', prompt: '', agentId: 'a1' } as never)
  await $.turn.complete({
    turnId: 's1',
    agentId: 'a1',
    answer: '',
    durationMs: 1,
    isAborted: false,
    reason: 'answer',
  } as never)
  seen.bucket = 'pass'
  for (let i = 0; i < 4; i++) await clock.advance(POLL_MS)
  expect(seen.prompts).toEqual([])
  const read = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as { context?: string[] }
  expect(read.context?.some(text => text.includes('o/r#7: all 1 checks settled'))).toBe(true)
})

const MANIFEST = JSON.stringify({ userConfig: { pollSeconds: { type: 'number' }, timeoutMinutes: { type: 'number' } } })
const SETTINGS = 'C:/Users/me/.claude/mods-data/ci-watch/settings.json'

test('the poll interval in the settings file applies from the start, and a new one takes over', async ($, on) => {
  const { seen, clock } = world(on)
  seen.isReadable = true
  seen.manifest = MANIFEST
  seen.files.set(SETTINGS, '{"pollSeconds":60}')
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  await clock.advance(30_000)
  expect(seen.checksRead).toBe(0)
  await clock.advance(30_000)
  expect(seen.checksRead).toBe(1)
  // A new interval: the old timer ticks once more, then the new one runs.
  await $.command.run({ command: 'ci-watch', args: 'set pollSeconds 30' } as never)
  await clock.advance(60_000)
  expect(seen.checksRead).toBe(2)
  await clock.advance(30_000)
  expect(seen.checksRead).toBe(3)
})
