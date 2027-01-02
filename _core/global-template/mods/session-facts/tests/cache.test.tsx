import type { On, SessionPromptCache } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import {
  checkCache,
  idleCompactAt,
  idleCompactMin,
  isIdleCompactDue,
  nextLifetime,
  parseMemory,
  SHORT_LIFETIME_MS,
  writtenLifetime,
} from '../hooks/cache'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
// Walking the clock through an hour or more of countdown runs close to the default
// 5 s limit on a loaded Windows runner.
const LONG = { timeoutMs: 15_000 }
const NOW = Date.UTC(2026, 9, 2, 16, 0, 0)
const WARM = {
  input_tokens: 10,
  output_tokens: 500,
  cache_read_input_tokens: 200_000,
  cache_creation_input_tokens: 1_000,
}
const COLD = {
  input_tokens: 10,
  output_tokens: 500,
  cache_read_input_tokens: 20_000,
  cache_creation_input_tokens: 230_000,
}
const AT = { at: NOW, lifetimeMs: HOUR, isFreshWindow: false }

const CHECK_CASES: {
  name: string
  usage: typeof WARM
  c: Partial<typeof AT> & { sinceLastMs?: number }
  miss?: string
}[] = [
  { name: 'warm', usage: WARM, c: { sinceLastMs: 50 * MINUTE } },
  { name: 'reads as much as it writes is still warm', usage: { ...WARM, cache_creation_input_tokens: 200_000 }, c: {} },
  { name: 'cold at session start or after a reload', usage: COLD, c: {}, miss: 'expected' },
  {
    name: 'cold after a compaction or a model change',
    usage: COLD,
    c: { sinceLastMs: MINUTE, isFreshWindow: true },
    miss: 'expected',
  },
  { name: 'cold one step under 5 minutes', usage: COLD, c: { sinceLastMs: SHORT_LIFETIME_MS - 1 }, miss: 'early' },
  { name: 'cold at 5 minutes', usage: COLD, c: { sinceLastMs: SHORT_LIFETIME_MS }, miss: 'short' },
  { name: 'cold one step under the lifetime', usage: COLD, c: { sinceLastMs: HOUR - 1 }, miss: 'short' },
  { name: 'cold at the lifetime', usage: COLD, c: { sinceLastMs: HOUR }, miss: 'expired' },
  {
    name: 'cold past a 5-minute lifetime',
    usage: COLD,
    c: { sinceLastMs: 6 * MINUTE, lifetimeMs: SHORT_LIFETIME_MS },
    miss: 'expired',
  },
]

for (const { name, usage, c, miss } of CHECK_CASES) {
  test(`checkCache: ${name}`, () => {
    const resent = usage.cache_creation_input_tokens
    expect(checkCache(usage, { ...AT, ...c })).toEqual(miss ? { at: NOW, resent, miss } : { at: NOW, resent })
  })
}

test('nextLifetime: 5 minutes once a miss proves it, the setting again once a warm request outlives it', () => {
  const check = (miss?: 'short' | 'early' | 'expired') => ({ at: NOW, resent: 1, ...(miss ? { miss } : {}) })
  expect(nextLifetime(check('short'), 20 * MINUTE, HOUR, HOUR)).toBe(SHORT_LIFETIME_MS)
  expect(nextLifetime(check('early'), MINUTE, HOUR, HOUR)).toBe(HOUR)
  expect(nextLifetime(check(), SHORT_LIFETIME_MS, SHORT_LIFETIME_MS, HOUR)).toBe(SHORT_LIFETIME_MS)
  expect(nextLifetime(check(), SHORT_LIFETIME_MS + 1, SHORT_LIFETIME_MS, HOUR)).toBe(HOUR)
  expect(nextLifetime(check(), undefined, SHORT_LIFETIME_MS, HOUR)).toBe(SHORT_LIFETIME_MS)
})

// A compaction needs a conversation to compact, or the test kit runs no plugin's hook.
const COMPACTION = { trigger: 'auto', messages: [{ role: 'user', text: 'old', toolUses: [] }] } as never
const PROPS = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never

function world(on: On, env: Record<string, string> = {}) {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/Users/me', ...env })
  // The zone probe, or the transcript's cache lines when the command names the transcript.
  const transcript = { lines: '', reads: [] as string[] }
  const runs: string[][] = []
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    const path = e.argv.length === 4 && e.argv[1] === '-e' ? e.argv[3] : undefined
    if (path) transcript.reads.push(path)
    const stdout = path ? transcript.lines : '420 America/Phoenix\n'
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  // `usage.isDown`: the engine cannot answer, so the row keeps its last reading. `usage.promptCache`: the
  // cache as the engine reports it; none by default, as on a version that reports none.
  const usage: { isDown: boolean; promptCache?: SessionPromptCache } = { isDown: false }
  on('session.usage', () => {
    if (usage.isDown) throw new Error('usage is down')
    const { promptCache } = usage
    return { value: { startedAt: 0, context: { tokens: 250_000, window: 500_000 }, rateLimits: [], promptCache } }
  })
  // The merged settings; a test adds keys (`autoCompactEnabled`).
  const settings: Record<string, unknown> = {}
  on('settings.read', () => ({ value: { pluginConfigs: {}, ...settings } }) as never)
  // The data folder, keyed with forward slashes; usage-guard's pause file only when a test puts it there.
  // The engine's global config, which it writes at first start.
  const files = new Map<string, string>([['C:/Users/me/.claude.json', '{}']])
  const session = { id: 's1' }
  on('session.id', () => ({ value: session.id }))
  on('fs.read', ($, e) => {
    const path = e.path.replaceAll('\\', '/')
    // The mod's manifest, wherever the plugin root is, under the key `plugin.json`.
    const text = files.get(path) ?? (path.endsWith('/plugin.json') ? files.get('plugin.json') : undefined)
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', ($, e) => {
    files.set(e.path.replaceAll('\\', '/'), e.text)
    return { value: undefined }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  // Each compaction the engine runs, by its trigger; one waits on `hold.until` when a test sets it.
  const compactions: string[] = []
  const hold: { until?: Promise<void> } = {}
  on('session.compact', async ($, e) => {
    compactions.push(String(e.trigger))
    await hold.until
    return { messages: [{ role: 'user', text: 'SUMMARY', toolUses: [] }], tokensAfter: 40_000 } as never
  })
  // turn.step streams: the stand-in for the model answers with no chunks, at the usage the test set.
  const reply = { usage: WARM as object | null, model: 'claude-opus-5-5', thinkMs: 0 }
  on('turn.step', async function* ($, e) {
    if (reply.thinkMs) await clock.advance(reply.thinkMs)
    const usage = reply.usage && { ...reply.usage, model: reply.model }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage } as never
  })
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('ui.render', () => ({ type: 'Box', children: [] }) as never)
  return { session, clock, reply, transcript, files, compactions, hold, usage, settings, runs }
}

// A streaming event runs only as it is read.
async function drain(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const chunk of stream) void chunk
}

async function turn($: Engine, step: { index?: number; agentId?: string } = {}): Promise<void> {
  await drain($.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1, ...step } as never))
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, reason: 'answer' } as never)
}

async function row($: Engine) {
  return $.ui.mount({ plugin: 'session-facts', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
}

async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
}

test('a miss two minutes after a reply says the cache broke early and what it resent', LONG, async ($, on) => {
  const { clock, reply } = world(on)
  await start($)
  await turn($)
  await clock.advance(2 * MINUTE)
  reply.usage = COLD
  await turn($)
  const ui = await row($)
  expect(
    await ui.find({ type: 'Text', text: /^cache broke early · resent 230k$/, color: 'yellow' } as never),
  ).toBeDefined()
  await clock.advance(15 * MINUTE)
  expect(await ui.find({ type: 'Text', text: /cache broke/ })).toBeUndefined()
})

test('a miss twenty minutes in switches the countdown to 5 minutes and names the cold start', LONG, async ($, on) => {
  const { clock, reply } = world(on)
  await start($)
  await turn($)
  await clock.advance(20 * MINUTE)
  reply.usage = COLD
  await turn($)
  const ui = await row($)
  const text = /^cache lasts 5m · 5m left · cold start 250k$/
  expect(await ui.find({ type: 'Text', text, color: 'yellow' } as never)).toBeDefined()
  await clock.advance(5 * MINUTE)
  expect(await ui.find({ type: 'Text', text: /^cache lasts 5m · likely expired · cold start 250k$/ })).toBeDefined()
})

test('an expected miss stays quiet: session start, a compaction, a model change', async ($, on) => {
  const { clock, reply } = world(on)
  reply.usage = COLD
  await start($)
  await turn($)
  await $.session.compact(COMPACTION)
  await clock.advance(MINUTE)
  await turn($)
  await clock.advance(MINUTE)
  reply.model = 'claude-sonnet-5-5'
  await turn($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
})

test('only the first request of the main conversation counts', async ($, on) => {
  const { clock, reply } = world(on)
  await start($)
  await turn($)
  await clock.advance(2 * MINUTE)
  reply.usage = COLD
  await turn($, { index: 1 })
  await turn($, { agentId: 'a1' })
  reply.usage = null
  await turn($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
})

const line = (written: Record<string, number>, extra: object = {}) =>
  JSON.stringify({ ...extra, message: { usage: { cache_creation: written } } })
const ONE_HOUR = line({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_455 })
const FIVE_MINUTES = line({ ephemeral_5m_input_tokens: 900, ephemeral_1h_input_tokens: 0 })

test('writtenLifetime: the newest main-conversation write names the lifetime', () => {
  expect(writtenLifetime(ONE_HOUR)).toBe(HOUR)
  expect(writtenLifetime(FIVE_MINUTES)).toBe(SHORT_LIFETIME_MS)
  expect(writtenLifetime([ONE_HOUR, FIVE_MINUTES].join('\n'))).toBe(SHORT_LIFETIME_MS)
  expect(writtenLifetime([FIVE_MINUTES, ONE_HOUR].join('\n'))).toBe(HOUR)
  // A subagent's line, a write of nothing and a cut-off line are skipped.
  const subagent = line({ ephemeral_5m_input_tokens: 900 }, { isSidechain: true })
  const nothing = line({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 })
  expect(writtenLifetime([ONE_HOUR, subagent, nothing, '{"message":{"us'].join('\n'))).toBe(HOUR)
  expect(writtenLifetime('')).toBeUndefined()
})

const STOP = { transcript_path: 'C:/t/s1.jsonl', stop_hook_active: false } as never

declare function setTimeout(callback: () => void, ms: number): unknown

type Mounted = Awaited<ReturnType<typeof row>>

// The transcript is read in the background once the turn ends, so the row shows what it found a moment
// later: look again for up to two seconds.
async function findSoon(ui: Mounted, query: Parameters<Mounted['find']>[0]) {
  for (let tries = 0; tries < 200; tries++) {
    const found = await ui.find(query)
    if (found) return found
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
  return undefined
}

test('the countdown runs on the lifetime the transcript shows, not the setting', async ($, on) => {
  const { transcript } = world(on)
  transcript.lines = FIVE_MINUTES
  await start($)
  await turn($)
  await $.classic.Stop(STOP)
  expect(transcript.reads).toEqual(['C:/t/s1.jsonl'])
  const ui = await row($)
  const text = /^cache 5m left · cold start 250k$/
  expect(await findSoon(ui, { type: 'Text', text, color: 'yellow' } as never)).toBeDefined()
})

test('the countdown runs to the expiry and lifetime the engine reports, with no transcript read', async ($, on) => {
  const { transcript, usage } = world(on)
  transcript.lines = ONE_HOUR
  usage.promptCache = { isWarm: true, expiresAt: NOW + 4 * MINUTE, ttl: '5m' }
  await start($)
  await turn($)
  await $.classic.Stop(STOP)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache 4m left · cold start 250k$/ })).toBeDefined()
  expect(transcript.reads).toEqual([])
})

test('the idle compaction times itself off the reported expiry', async ($, on) => {
  const { clock, compactions, usage } = world(on)
  usage.promptCache = { isWarm: true, expiresAt: NOW + 30 * MINUTE, ttl: '1h' }
  await start($)
  await turn($)
  // Nine tenths into the hour that ends at the reported expiry is 24 minutes from now, plus the grace minute.
  await clock.advance(25 * MINUTE + 30_000)
  expect(compactions).toHaveLength(1)
})

test('a miss is judged on the lifetime its request was sent under', async ($, on) => {
  const { clock, reply, usage } = world(on)
  usage.promptCache = { isWarm: true, expiresAt: NOW + 5 * MINUTE, ttl: '5m' }
  await start($)
  await turn($)
  await clock.advance(10 * MINUTE)
  usage.promptCache = { isWarm: true, expiresAt: NOW + 70 * MINUTE, ttl: '1h' }
  reply.usage = COLD
  reply.thinkMs = 10_000
  await turn($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache expired · resent 230k$/ })).toBeDefined()
})

test('a report without an expiry still counts down from the reply, with no idle compaction', async ($, on) => {
  const { clock, compactions, usage } = world(on)
  usage.promptCache = { isWarm: false, ttl: '1h' }
  await start($)
  await turn($)
  await clock.advance(55 * MINUTE + 30_000)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache 4m left · cold start 250k$/ })).toBeDefined()
  expect(compactions).toEqual([])
})

test('an unreadable transcript keeps the setting', async ($, on) => {
  const { transcript } = world(on)
  transcript.lines = 'not json'
  await start($)
  await turn($)
  await $.classic.Stop(STOP)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
})

const MEMORY = 'C:/Users/me/.claude/mods-data/session-facts/s1.json'
const MARKER = MEMORY.replace('.json', '.compact.json')
const PAUSE = 'C:/Users/me/.claude/mods-data/usage-guard/pause.json'

test('parseMemory: the saved facts, or nothing for a torn or foreign file', () => {
  const check = { at: NOW, resent: 9, miss: 'early' }
  const saved = { lastResponseAt: NOW, lifetimeMs: HOUR, isLifetimeRead: true, lastModel: 'm', check }
  expect(parseMemory(JSON.stringify(saved))).toEqual(saved)
  // A file from before the flag existed reads as a guessed lifetime.
  expect(parseMemory(JSON.stringify({ lastResponseAt: NOW, lifetimeMs: HOUR }))?.isLifetimeRead).toBe(false)
  expect(parseMemory(JSON.stringify({ ...saved, check: { at: NOW, resent: 9, miss: 'odd' } }))?.check).toBeUndefined()
  expect(parseMemory(JSON.stringify({ lifetimeMs: HOUR }))).toBeUndefined()
  expect(parseMemory('{"lastResponseAt": 1')).toBeUndefined()
  expect(parseMemory('')).toBeUndefined()
})

test('each reply is remembered in the data folder', async ($, on) => {
  const { files } = world(on)
  await start($)
  await turn($)
  expect(parseMemory(files.get(MEMORY) ?? '')).toEqual(
    expect.objectContaining({ lastResponseAt: NOW, lifetimeMs: HOUR, lastModel: 'claude-opus-5-5' }),
  )
})

test('a reply after a /clear is remembered under the new session, not the ended one', async ($, on) => {
  const { files, session } = world(on)
  await start($)
  await turn($)
  const ended = files.get(MEMORY)
  // A /clear moves the id in the same process, with no second session.start.
  session.id = 's2'
  files.delete(MEMORY)
  await turn($)
  expect(ended).toBeDefined()
  expect(files.has(MEMORY)).toBe(false)
  expect(parseMemory(files.get(MEMORY.replace('s1', 's2')) ?? '')?.lastResponseAt).toBe(NOW)
})

test('the cache lifetime saved in the settings file starts the countdown', async ($, on) => {
  const { files } = world(on)
  files.set('plugin.json', JSON.stringify({ userConfig: { cacheTtlMinutes: { type: 'number' } } }))
  files.set('C:/Users/me/.claude/mods-data/session-facts/settings.json', '{"cacheTtlMinutes":5}')
  await start($)
  await turn($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache 5m left · cold start 250k$/ })).toBeDefined()
})

test('after a reload the countdown carries on from the remembered reply', async ($, on) => {
  const { files } = world(on)
  files.set(MEMORY, JSON.stringify({ lastResponseAt: NOW - 55 * MINUTE, lifetimeMs: HOUR }))
  await start($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache 5m left · cold start 250k$/ })).toBeDefined()
})

test('a break right after a reload is flagged, not taken for a fresh start', async ($, on) => {
  const { files, reply } = world(on)
  const remembered = { lastResponseAt: NOW - 2 * MINUTE, lifetimeMs: HOUR, lastModel: 'claude-opus-5-5' }
  files.set(MEMORY, JSON.stringify(remembered))
  reply.usage = COLD
  await start($)
  await turn($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache broke early · resent 230k$/ })).toBeDefined()
})

test('a miss is timed when the request is sent, not after a long reply', async ($, on) => {
  const { clock, reply, transcript } = world(on)
  transcript.lines = FIVE_MINUTES
  await start($)
  await turn($)
  await $.classic.Stop(STOP)
  await clock.advance(3 * MINUTE)
  // Broken three minutes into a five-minute cache; timed after a 2.5-minute reply it would read expired.
  reply.usage = COLD
  reply.thinkMs = 150_000
  await turn($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache broke early · / })).toBeDefined()
})

test('a compaction later in a turn does not hide a real expiry on the next one', LONG, async ($, on) => {
  const { clock, reply } = world(on)
  await start($)
  await drain($.turn.step({ turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never))
  await $.session.compact(COMPACTION)
  await drain($.turn.step({ turnId: 't', index: 1, model: 'claude-opus-5-5', messageCount: 1 } as never))
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, reason: 'answer' } as never)
  await clock.advance(2 * HOUR)
  reply.usage = COLD
  await turn($)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache expired · resent 230k$/ })).toBeDefined()
})

test('a lifetime the transcript confirmed is not cut to 5 minutes by a mid-life break', async ($, on) => {
  const { clock, reply, transcript } = world(on)
  transcript.lines = ONE_HOUR
  await start($)
  await turn($)
  await $.classic.Stop(STOP)
  // Twenty minutes in, the prefix changes for another reason (a tool server attaching): a miss, not a 5-minute cache.
  await clock.advance(20 * MINUTE)
  reply.usage = COLD
  await turn($)
  await clock.advance(10 * MINUTE)
  const ui = await row($)
  // Named a break, and the countdown keeps the hour: 30 of its minutes are still ahead, so it stays hidden.
  expect(await ui.find({ type: 'Text', text: /^cache broke early · resent 230k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /left|likely expired|lasts 5m/ })).toBeUndefined()
})

test('idleCompactMin: 200k unless the variable names a size, never under 100k', () => {
  const cases: [string | undefined, number][] = [
    [undefined, 200_000],
    ['', 200_000],
    ['lots', 200_000],
    ['0', 200_000],
    ['-5', 200_000],
    ['99999', 100_000],
    ['100000', 100_000],
    ['150000', 150_000],
    ['400000', 400_000],
  ]
  for (const [raw, tokens] of cases) expect([raw, idleCompactMin(raw)]).toEqual([raw, tokens])
})

test('idleCompactAt: nine tenths into a one-hour lifetime, from the minimum size up', () => {
  const at = NOW + 54 * MINUTE
  const cases: [number, number | undefined, number | undefined][] = [
    [HOUR, 200_000, at],
    [HOUR, 199_999, undefined],
    [HOUR, 450_000, at],
    [HOUR, undefined, undefined],
    [SHORT_LIFETIME_MS, 450_000, undefined],
  ]
  for (const [lifetime, tokens, expected] of cases) {
    expect([lifetime, tokens, idleCompactAt(NOW, lifetime, tokens, 200_000)]).toEqual([lifetime, tokens, expected])
  }
})

test('a big conversation counts down to the idle compaction, uncolored, instead of the cold start', async ($, on) => {
  const { clock } = world(on)
  await start($)
  await turn($)
  await clock.advance(50 * MINUTE)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache 10m left · idle compact ~09:54$/, color: undefined } as never))
    .toBeDefined()
  // Its time passed with no compaction (someone at the keyboard, a turn running): the cold start is back.
  await clock.advance(5 * MINUTE)
  const text = /^cache 5m left · cold start 250k$/
  expect(await ui.find({ type: 'Text', text, color: 'yellow' } as never)).toBeDefined()
})

test('a minimum raised past the conversation size keeps the cold start countdown', async ($, on) => {
  const { clock } = world(on, { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '300000' })
  await start($)
  await turn($)
  await clock.advance(50 * MINUTE)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache 10m left · cold start 250k$/ })).toBeDefined()
})

test('after a compaction the countdown waits for the next reply', LONG, async ($, on) => {
  const { clock } = world(on)
  await start($)
  await turn($)
  await clock.advance(54 * MINUTE)
  await $.session.compact(COMPACTION)
  await clock.advance(10 * MINUTE)
  const ui = await row($)
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await turn($)
  await clock.advance(55 * MINUTE)
  expect(await ui.find({ type: 'Text', text: /^cache 5m left/ })).toBeDefined()
})

test('a resumed plan session still says plan usage is unknown until its first reply', async ($, on) => {
  const { files } = world(on)
  files.set(MEMORY, JSON.stringify({ lastResponseAt: NOW - MINUTE, lifetimeMs: HOUR }))
  const seen: string[] = []
  on('prompt.submit', ($, e) => {
    seen.push(...(e.context ?? []))
    return { text: e.text, context: e.context }
  })
  await start($)
  await $.prompt.submit({ text: 'hello again' } as never)
  expect(seen.join('\n')).toContain('plan used: unknown until the first response')
})

test('isIdleCompactDue: a minute past the idle time, before the cache goes cold, once per reply', () => {
  const idleAt = NOW + 54 * MINUTE
  const expiresAt = NOW + HOUR
  const due = (now: number, triedFor?: number) => isIdleCompactDue(now, idleAt, expiresAt, NOW, triedFor)
  expect(due(idleAt + MINUTE - 1)).toBe(false)
  expect(due(idleAt + MINUTE)).toBe(true)
  expect(due(expiresAt - 1)).toBe(true)
  expect(due(expiresAt)).toBe(false)
  expect(due(idleAt + MINUTE, NOW)).toBe(false)
  expect(due(idleAt + MINUTE, NOW - HOUR)).toBe(true)
  // No idle time (a small conversation, a short lifetime, a compaction since the reply) or no reply yet.
  expect(isIdleCompactDue(idleAt + MINUTE, undefined, expiresAt, NOW, undefined)).toBe(false)
  expect(isIdleCompactDue(idleAt + MINUTE, idleAt, expiresAt, undefined, undefined)).toBe(false)
})

// Claude Code 2.1.293 stopped compacting idle conversations itself: the mod steps in.
test('an idle big conversation is compacted by the mod a minute past the idle time, once', async ($, on) => {
  const { clock, compactions } = world(on)
  await start($)
  await turn($)
  await clock.advance(54 * MINUTE + 30_000)
  expect(compactions).toEqual([])
  await clock.advance(MINUTE)
  expect(compactions).toHaveLength(1)
  await clock.advance(3 * MINUTE)
  expect(compactions).toHaveLength(1)
})

// A subagent's turn end is not a reply of main's: main's cache lifetime still runs from main's reply.
test("a subagent's turn ending after the reply does not move the idle compaction", async ($, on) => {
  const { clock, compactions } = world(on)
  await start($)
  await turn($)
  await clock.advance(20 * MINUTE)
  await $.turn.complete({ turnId: 's', agentId: 'a1', answer: '', durationMs: 1, reason: 'answer' } as never)
  await clock.advance(35 * MINUTE + 30_000)
  expect(compactions).toHaveLength(1)
})

test('a conversation under the minimum is never compacted on idle', async ($, on) => {
  const { clock, compactions } = world(on, { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '300000' })
  await start($)
  await turn($)
  await clock.advance(70 * MINUTE)
  expect(compactions).toEqual([])
})

test("the engine's own idle compaction runs first: the mod stays out", async ($, on) => {
  const { clock, compactions, files } = world(on)
  await start($)
  await turn($)
  await clock.advance(54 * MINUTE + 30_000)
  const startedAt = clock.now()
  await $.session.compact(COMPACTION)
  // The marker a module left running by a hot reload reads, written as the compaction starts.
  expect(JSON.parse(files.get(MARKER) ?? '{}')).toEqual({ startedAt })
  await clock.advance(4 * MINUTE)
  expect(compactions).toHaveLength(1)
})

test('a precompute or subagent compaction writes no marker', async ($, on) => {
  const { files } = world(on)
  await start($)
  await turn($)
  await $.session.compact({ ...(COMPACTION as object), trigger: 'precompute' } as never)
  await $.session.compact({ ...(COMPACTION as object), agentId: 'a1' } as never)
  expect(files.get(MARKER)).toBeUndefined()
})

// The person's off switches: the mod's own setting, the engine's variables and auto-compact in /config.
const OFF_SWITCHES: [string, (w: ReturnType<typeof world>) => void, Record<string, string>?][] = [
  [
    'the setting off',
    w => {
      w.files.set('plugin.json', JSON.stringify({ userConfig: { idleCompact: { type: 'boolean' } } }))
      w.files.set('C:/Users/me/.claude/mods-data/session-facts/settings.json', '{"idleCompact":false}')
    },
  ],
  ['DISABLE_AUTO_COMPACT set', () => {}, { DISABLE_AUTO_COMPACT: '1' }],
  ['DISABLE_COMPACT set', () => {}, { DISABLE_COMPACT: 'true' }],
  ['auto-compact off in the settings', w => void (w.settings.autoCompactEnabled = false)],
  // Claude Code 2.1.299's own switch for idle compaction alone.
  ['idle compaction off in the settings', w => void (w.settings.idleCompaction = false)],
  ['auto-compact off in /config', w => w.files.set('C:/Users/me/.claude.json', '{"autoCompactEnabled":false}')],
  // Read while another session rewrites it, or missing: the off switch may be in it.
  ['the global config torn', w => w.files.set('C:/Users/me/.claude.json', '{"autoCompactEnabled":fal')],
  ['the global config unreadable', w => void w.files.delete('C:/Users/me/.claude.json')],
]
for (const [name, set, env] of OFF_SWITCHES) {
  test(`with ${name}, an idle conversation is never compacted`, async ($, on) => {
    const w = world(on, env)
    set(w)
    await start($)
    await turn($)
    await w.clock.advance(56 * MINUTE)
    expect(w.compactions).toEqual([])
  })
}

test('a compaction still running past the grace minute is never joined by a second one', async ($, on) => {
  const { clock, compactions, hold } = world(on)
  await start($)
  await turn($)
  await clock.advance(54 * MINUTE + 30_000)
  let release = () => {}
  hold.until = new Promise<void>(resolve => {
    release = resolve
  })
  const running = $.session.compact(COMPACTION)
  await clock.advance(4 * MINUTE)
  expect(compactions).toHaveLength(1)
  release()
  await running
})

test('a session resumed past the idle time is in use again: no compaction', async ($, on) => {
  const { clock, files, compactions } = world(on)
  files.set(MEMORY, JSON.stringify({ lastResponseAt: NOW - 55 * MINUTE, lifetimeMs: HOUR, isLifetimeRead: true }))
  await start($)
  await clock.advance(2 * MINUTE)
  expect(compactions).toEqual([])
})

test("a fresh reply counts even while the row's reading is stale", async ($, on) => {
  const { clock, compactions, usage } = world(on)
  await start($)
  await turn($)
  await clock.advance(50 * MINUTE)
  usage.isDown = true
  await turn($)
  await clock.advance(5 * MINUTE + 30_000)
  expect(compactions).toEqual([])
})

// A turn that failed before any request reached the API left the cache as it was: cold an hour after the reply.
test('a turn that ended with no request never stretches the idle window past the cold cache', async ($, on) => {
  const { clock, compactions, reply } = world(on)
  await start($)
  await turn($)
  await clock.advance(30 * MINUTE)
  reply.usage = null
  await turn($)
  await clock.advance(55 * MINUTE + 30_000)
  expect(compactions).toEqual([])
})

test('a module left running by a hot reload never compacts past a newer reply', async ($, on) => {
  const { clock, files, compactions } = world(on)
  await start($)
  await turn($)
  // What the newer module writes on its own reply.
  files.set(MEMORY, JSON.stringify({ lastResponseAt: NOW + 50 * MINUTE, lifetimeMs: HOUR, isLifetimeRead: true }))
  await clock.advance(55 * MINUTE + 30_000)
  expect(compactions).toEqual([])
})

test('a session the last reply was not in is never compacted on idle', async ($, on) => {
  const { clock, compactions, files, session } = world(on)
  await start($)
  await turn($)
  const remembered = files.get(MEMORY)
  // A /clear or an in-process resume, with no reply in the new session yet.
  session.id = 's2'
  await clock.advance(55 * MINUTE + 30_000)
  expect(files.get(MEMORY)).toBe(remembered)
  expect(compactions).toEqual([])
})

// A module left running by a hot reload, once the newer one handled a reply in another session.
const AFTER_A_REPLY_ELSEWHERE: [string, string][] = [
  ['the session that got it stays open', 's2'],
  ['the earlier session is opened again', 's1'],
]
for (const [name, openId] of AFTER_A_REPLY_ELSEWHERE) {
  test(`after a reply in another session, ${name}: no compaction on idle`, async ($, on) => {
    const { clock, compactions, files, session } = world(on)
    // What the newer module records for its own replies.
    let newer: { sessionId: string; at: number } | undefined
    on('state.get', { plugin: 'session-facts', key: 'lastReply' }, ($, e, next) =>
      newer ? ({ value: { value: newer, version: 2 } } as never) : next(e))
    await start($)
    await turn($)
    const remembered = files.get(MEMORY)
    session.id = 's2'
    await clock.advance(30 * MINUTE)
    newer = { sessionId: 's2', at: NOW + 30 * MINUTE }
    session.id = openId
    await clock.advance(25 * MINUTE + 30_000)
    expect(files.get(MEMORY)).toBe(remembered)
    expect(compactions).toEqual([])
  })
}

test('a compaction another module started since the reply keeps this one out', async ($, on) => {
  const { clock, files, compactions } = world(on)
  await start($)
  await turn($)
  await clock.advance(54 * MINUTE + 30_000)
  // What the hook of a module loaded by a hot reload writes as its compaction starts.
  files.set(MARKER, JSON.stringify({ startedAt: NOW + 54 * MINUTE }))
  await clock.advance(2 * MINUTE)
  expect(compactions).toEqual([])
})

// The sweep is the mod's own script, given the data folder and this session (test-helper/sweep.spec.cjs
// runs it on real files).
test('set-up runs the sweep script on the data folder for this session', async ($, on) => {
  const { runs } = world(on)
  await start($)
  const sweep = runs.find(argv => argv[1]?.endsWith('/scripts/sweep.cjs'))
  expect(sweep?.slice(2)).toEqual(['C:/Users/me/.claude/mods-data/session-facts', 's1'])
  expect(sweep?.[0]).toBe('node')
})

// A usage-guard pause owns compaction until its wake: it skips one on purpose when the wake is near.
test('a usage-guard pause since the reply keeps the mod from compacting on idle', async ($, on) => {
  const { clock, compactions, files } = world(on)
  files.set(PAUSE, JSON.stringify({ status: 'active', wakeAt: NOW + 57 * MINUTE }))
  await start($)
  await turn($)
  await clock.advance(55 * MINUTE + 30_000)
  expect(compactions).toEqual([])
  await clock.advance(4 * MINUTE)
  expect(compactions).toEqual([])
})

test('a pause that woke before the reply leaves the idle compaction on', async ($, on) => {
  const { clock, compactions, files } = world(on)
  files.set(PAUSE, JSON.stringify({ status: 'active', wakeAt: NOW - HOUR }))
  await start($)
  await turn($)
  await clock.advance(55 * MINUTE + 30_000)
  expect(compactions).toHaveLength(1)
})

// With prompt caching off a reply reads and writes no cache: there is none to keep warm, so nothing to save.
test('a conversation whose replies touch no cache is never compacted on idle', async ($, on) => {
  const { clock, compactions, reply } = world(on)
  const none = { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  reply.usage = { input_tokens: 250_000, output_tokens: 500, ...none }
  await start($)
  await turn($)
  await clock.advance(55 * MINUTE + 30_000)
  expect(compactions).toEqual([])
})
