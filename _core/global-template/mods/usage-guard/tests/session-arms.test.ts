import { type Engine, expect, test } from 'claude-code/testing'
import { pickOffer } from '../hooks/arms'
import { NOTE_UNKEPT } from '../hooks/wake'
import {
  CARD_FILE,
  CLAIMS_DIR,
  doWork,
  endTurn,
  KEY,
  mountCard,
  NOW,
  PAUSE_FILE,
  pauseOf,
  RESET,
  resumes,
  start,
  WAKE,
  world,
  type World,
} from './world'

// A pause arms every session it holds with a resume of its own, so one session's resume can be cancelled alone.

const LONG = { timeoutMs: 15_000 }
// An arm this version wrote for work done in session sess-a.
const OWN_WORK = { session: 'sess-a', workedIn: ['sess-a'] }
const DISARM_FILE = 'C:/Users/me/.claude/mods-data/usage-guard/disarm.json'
const PAUSE_ARM_FILE = `${CLAIMS_DIR}/${KEY}-sess-a/arm.json`
const HOT = [{ kind: 'five_hour', percentUsed: 97, resetsAt: RESET }]
const pauseArmOf = (seen: World) => JSON.parse(seen.files.get(PAUSE_ARM_FILE) ?? 'null')

async function pauseWithWork($: Engine, seen: World): Promise<void> {
  await start($)
  await doWork($)
  seen.limits = HOT
  await endTurn($)
}

test("a disarm cancels only this session's resume; its saved work is offered nowhere", LONG, async ($, on) => {
  const seen = world(on)
  await pauseWithWork($, seen)
  expect(pauseArmOf(seen)).toEqual(expect.objectContaining({ wakeAt: WAKE, hasWork: true }))

  const answer = await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  expect(answer.text).toContain('Disarmed')
  expect(pauseArmOf(seen)?.isDeclined).toBe(true)
  expect(pauseOf(seen)?.status).toBe('active')
  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('an arm set by hand after a disarm still resumes the session at the reset, once', LONG, async ($, on) => {
  const seen = world(on)
  await pauseWithWork($, seen)
  await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  await seen.clock.advance(WAKE - NOW + 60_000)

  expect(resumes(seen)).toHaveLength(1)
})

test('a session that met the pause under an earlier version is armed knowing it saved work', LONG, async ($, on) => {
  const seen = world(on)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  const saved = { ...window, session: 'sess-a', root: 'C:/Repos/my-game', key: KEY }
  const pause = { ...window, status: 'active', percentUsed: 97, triggeredBy: 'x' }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  seen.files.set(`${CLAIMS_DIR}/work-${KEY}-sess-a/saved.json`, JSON.stringify(saved))
  seen.claims.add(`${KEY}-sess-a`)
  await start($)
  await seen.clock.advance(60_000)

  expect(pauseArmOf(seen)).toEqual(expect.objectContaining({ wakeAt: WAKE, hasWork: true }))
})

test('a pause arm that recorded work resumes though the wrap-up filed no work claim', LONG, async ($, on) => {
  const seen = world(on)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  const pause = { ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-a' }
  const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: true, ...OWN_WORK }
  seen.files.set(PAUSE_FILE, JSON.stringify(pause))
  seen.files.set(PAUSE_ARM_FILE, JSON.stringify(arm))
  seen.claims.add(`${KEY}-sess-a`)
  await start($)
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toHaveLength(1)
})

test('an arm carried over a /clear resumes here and takes its saved work off every offer', LONG, async ($, on) => {
  const seen = world(on)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: true, session: 'sess-old' }
  const saved = { ...window, session: 'sess-old', root: 'C:/Repos/my-game', key: KEY }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-old' }))
  seen.files.set(PAUSE_ARM_FILE, JSON.stringify(arm))
  seen.files.set(`${CLAIMS_DIR}/work-${KEY}-sess-old/saved.json`, JSON.stringify(saved))
  seen.claims.add(`${KEY}-sess-a`)
  await start($)
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toHaveLength(1)
  expect(seen.claims.has(`resume-${KEY}-sess-old`)).toBe(true)
})

test("a carried arm keeps each session's own record of work, and resumes this one's", LONG, async ($, on) => {
  const seen = world(on)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: false, session: 'sess-old' }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-old' }))
  seen.files.set(PAUSE_ARM_FILE, JSON.stringify(arm))
  await start($)
  // Work done after the /clear is this session's: the earlier session, reopened, must not resume it.
  await doWork($)
  await seen.clock.advance(60_000)

  const underOldId = JSON.parse(seen.files.get(`${CLAIMS_DIR}/${KEY}-sess-old/arm.json`) ?? 'null')
  expect(underOldId?.hasWork).toBe(false)
  // The earlier session saved nothing, and this session's wrap-up filed no claim: its own work still resumes.
  await seen.clock.advance(WAKE - NOW - 60_000)
  expect(resumes(seen)).toHaveLength(1)
})

test('a resume set by hand for the same reset still resumes the work the pause arm recorded', LONG, async ($, on) => {
  const seen = world(on)
  seen.hasTasksMod = true
  await start($)
  // Set before the pause, so its timer fires before the pause arm's at the same wake.
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: true, ...OWN_WORK }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-a' }))
  seen.files.set(PAUSE_ARM_FILE, JSON.stringify(arm))
  seen.claims.add(`${KEY}-sess-a`)
  await seen.clock.advance(60_000)
  await seen.clock.advance(WAKE - NOW - 60_000)

  expect(resumes(seen)).toHaveLength(1)
})

for (const [name, dropped, failed, declined] of [
  ['work dropped on the adopt card', true, false, false],
  ['a claim the helper could not make', false, true, false],
  ['a resume its own session cancelled', false, false, true],
] as const) {
  test(`an arm carried over a /clear does not resume ${name}`, LONG, async ($, on) => {
    const seen = world(on)
    const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
    const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: true, session: 'sess-old' }
    const saved = { ...window, session: 'sess-old', root: 'C:/Repos/my-game', key: KEY }
    const pause = { ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-old' }
    seen.files.set(PAUSE_FILE, JSON.stringify(pause))
    seen.files.set(PAUSE_ARM_FILE, JSON.stringify(arm))
    seen.files.set(`${CLAIMS_DIR}/work-${KEY}-sess-old/saved.json`, dropped ? 'null' : JSON.stringify(saved))
    if (failed) seen.failClaims = new Set([`resume-${KEY}-sess-old`])
    // The old session, reopened before the wake, pressed "Cancel resume (this session)".
    if (declined) seen.files.set(`${CLAIMS_DIR}/${KEY}-sess-old/arm.json`, JSON.stringify({ ...arm, isDeclined: true }))
    seen.claims.add(`${KEY}-sess-a`)
    await start($)
    await seen.clock.advance(WAKE - NOW)

    expect(resumes(seen)).toEqual([])
  })
}

test('the pause card cancels the resume of the session it shows in, or of all', LONG, async ($, on) => {
  const seen = world(on)
  await pauseWithWork($, seen)
  const ui = await mountCard($)
  await seen.clock.advance(2_000)
  await ui.press({ key: 'usage-disarm-here' })

  expect(pauseArmOf(seen)?.isDeclined).toBe(true)
  expect(pauseOf(seen)?.status).toBe('active')
  await ui.press({ key: 'usage-cancel' })
  expect(pauseOf(seen)?.status).toBe('cancelled')
})

test('the pause card offers this session alone a cancel when it worked after a /clear', LONG, async ($, on) => {
  const seen = world(on)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: false, session: 'sess-old' }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-old' }))
  seen.files.set(PAUSE_ARM_FILE, JSON.stringify(arm))
  await start($)
  await doWork($)
  await seen.clock.advance(60_000)
  const ui = await mountCard($)
  await seen.clock.advance(2_000)

  expect(await ui.find({ key: 'usage-disarm-here' })).toBeDefined()
})

test('a disarm holds after a /clear and after a restart', LONG, async ($, on) => {
  const seen = world(on)
  await pauseWithWork($, seen)
  await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)
  seen.sessionId = 'sess-b'
  await seen.clock.advance(60_000)
  // Saved under the new id too, so a restart into it finds the cancel.
  const underNewId = JSON.parse(seen.files.get(PAUSE_ARM_FILE.replace('sess-a', 'sess-b')) ?? 'null')
  expect(underNewId?.isDeclined).toBe(true)
  seen.sessionId = 'sess-a'
  await start($)
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toEqual([])
})

test('a disarm after a /clear marks the resume declined where its saved work is filed', LONG, async ($, on) => {
  const seen = world(on)
  await pauseWithWork($, seen)
  seen.sessionId = 'sess-b'
  await seen.clock.advance(60_000)
  await $.command.run({ command: 'usage-guard', args: 'disarm' } as never)

  expect(pauseArmOf(seen)?.isDeclined).toBe(true)
})

// The wrap-up's note lands only on a resume that will still run: before this session's next check sees either end.
const ENDED_CASES: [string, (seen: World) => void][] = [
  ['another session cancelled every resume', seen => seen.files.set(DISARM_FILE, JSON.stringify({ at: NOW + 1 }))],
  [
    'the pause was cancelled',
    seen => seen.files.set(PAUSE_FILE, JSON.stringify({ ...pauseOf(seen), status: 'cancelled' })),
  ],
]
for (const [label, end] of ENDED_CASES)
  test(`the wrap-up's note writes nothing once ${label}`, LONG, async ($, on) => {
    const seen = world(on)
    await pauseWithWork($, seen)
    end(seen)
    const answer = await $.tool.call({ tool: 'mcp__usage-guard__note', note: 'finish the parser fix' } as never)

    expect(answer).toEqual(expect.objectContaining({ result: NOTE_UNKEPT }))
    expect(pauseArmOf(seen)?.note).toBeUndefined()
  })

test("another session's disarm-global drops this session's arm at its next check", LONG, async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  seen.files.set(DISARM_FILE, JSON.stringify({ at: NOW + 1 }))
  await seen.clock.advance(60_000)

  await seen.clock.advance(WAKE - NOW)
  expect(resumes(seen)).toEqual([])
})

test('an arm set after a disarm-global stands', LONG, async ($, on) => {
  const seen = world(on)
  seen.files.set(DISARM_FILE, JSON.stringify({ at: NOW - 1 }))
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toHaveLength(1)
})

test('disarm-global with no pause raises no card', async ($, on) => {
  const seen = world(on)
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'disarm-global' } as never)

  expect(seen.files.has(CARD_FILE)).toBe(false)
})

test('a closed session\'s arm set before a disarm-global is not offered', () => {
  const arm = { kind: 'five_hour', resetsAt: RESET, wakeAt: NOW - 10 * 60_000, root: 'C:/Repos/my-game', setAt: 1 }
  const files = [{ name: 'sess-b.json', text: JSON.stringify(arm) }]
  expect(pickOffer(files, 'sess-a', 'C:/Repos/my-game', NOW)?.owner).toBe('sess-b')
  expect(pickOffer(files, 'sess-a', 'C:/Repos/my-game', NOW, { at: 2 })).toBeUndefined()
})

test('an arm saved before session ids existed resumes no work on its flag alone', LONG, async ($, on) => {
  const seen = world(on)
  const window = { kinds: ['five_hour'], resetsAt: RESET, wakeAt: WAKE }
  // Under the earlier version a session's copy could carry work another session did after a /clear.
  const arm = { key: KEY, resetsAt: RESET, wakeAt: WAKE, setAt: NOW, hasWork: true, session: 'sess-a' }
  seen.files.set(PAUSE_FILE, JSON.stringify({ ...window, status: 'active', percentUsed: 99, triggeredBy: 'sess-a' }))
  seen.files.set(PAUSE_ARM_FILE, JSON.stringify(arm))
  seen.claims.add(`${KEY}-sess-a`)
  await start($)
  await seen.clock.advance(WAKE - NOW)

  expect(resumes(seen)).toHaveLength(0)
})
