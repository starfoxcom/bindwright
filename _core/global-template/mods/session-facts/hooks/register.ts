import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionPromptCache, TurnUsage } from 'claude-code'

import type { Budgets, CacheCheck } from '../types'
import { type Account, accountText, nextAccount, readAccount } from './account'
import { compactedMark, contextText, growthOnScreen, phoneText, registerBudgetsView, shortLocal } from './budgets'
import {
  checkCache,
  IDLE_COMPACT_MIN_TOKENS,
  idleCompactAt,
  idleCompactMin,
  isIdleCompactDue,
  nextLifetime,
  parseMemory,
  reportedLifetime,
  SWEEP_SCRIPT,
  READ_CACHE_LINES,
  writtenLifetime,
} from './cache'
import {
  dueLevels,
  GROWTH_SCRIPT,
  isBreak,
  NOTHING_SHOWN,
  noticeText,
  parseFreshStart,
  parseGrowth,
} from './freshstart'
import { awayPart, awaySince, isDrawnAnywhere, promptOrigin } from './away'
import { withStaleState } from './kept'
import type { SharedPlan } from './plan'
import { parseSharedPlan, planPart, SHARED_PLAN_FILE, sharedPlanText, wakePart } from './plan'
import { givenDir, applyFile, register as settings, SETTINGS_PANE } from './settings'

// The hooks run in a sandbox with no time zone of its own, so the host's
// UTC offset and zone name are read once per load and again every hour
// (travel, a DST change). The compaction window is read live from the engine
// at each prompt.
const HOUR_MS = 60 * 60 * 1000
const READ_ZONE = [
  'node',
  '-e',
  'console.log(new Date().getTimezoneOffset() + " " + Intl.DateTimeFormat().resolvedOptions().timeZone)',
]

type Zone = { offsetMinutes: number; name: string }
type Window = { size: number; compactsAt?: number }
type Compaction = { at: number }

const UTC: Zone = { offsetMinutes: 0, name: 'UTC (host zone unread)' }

const HINT = '[help | settings | set | phone]'
export const HELP = [
  '/session-facts: the budgets row (context, plan usage, cache) and the time and budgets line on every prompt.',
  '  /session-facts settings  open the settings pane',
  '  /session-facts set       change a setting: set <name> <value>; alone, list them',
  '  /session-facts phone     the same as text, for phone chats',
  '  /session-facts help      this list',
].join('\n')

async function readZone($: EngineInterface): Promise<Zone> {
  try {
    const { exitCode, stdout } = await $.process.run(READ_ZONE, { timeoutMs: 10_000 })
    const [offset, name] = stdout.trim().split(' ')
    const offsetMinutes = Number(offset)
    if (exitCode !== 0 || !Number.isFinite(offsetMinutes) || !name) return UTC
    return { offsetMinutes, name }
  } catch {
    return UTC
  }
}

// The compaction window is what the app's context meter measures against.
async function readWindow($: EngineInterface): Promise<Window | undefined> {
  try {
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const breakdown = context.breakdown
    if (!breakdown) return undefined
    return { size: breakdown.rawMaxTokens, compactsAt: breakdown.autoCompactThreshold }
  } catch {
    return undefined
  }
}

function formatLocal(nowMs: number, zone: Zone): string {
  const local = new Date(nowMs - zone.offsetMinutes * 60_000)
  return `${local.toISOString().slice(0, 19).replace('T', ' ')} ${zone.name}`
}

// The budgets row's figures, its bar drawn as colored squares since the State line copied from
// this is read on the phone. Until the first response after a compaction the fill is unknown: the
// compaction's own size counts only the kept messages, never the system prompt, tools and rules every
// request carries, so it read far below the real fill (4% for a real 27%, 2026-10-04).
function contextPart(tokens: number | undefined, fullWindow: number, now: number): { text: string; isKnown: boolean } {
  const fill = tokens
  const { window, compactLine } = live
  const text = contextText(fill, window?.size ?? fullWindow, window?.compactsAt, true, compactLine)
  const mark = compactedMark(live.compaction?.at, live.zone.offsetMinutes, now)
  const unknown = fill === undefined ? ' (unknown until the first response of this window)' : ''
  return { text: text + mark + unknown, isKnown: fill !== undefined }
}

// `isPartial`: a figure is unknown or borrowed, so a later line in the same turn can do better.
// `account`: the account the line shows, recorded only once the line goes out, so a switch is noted on a sent line.
// `ctx`: the context text the State line copies, so a later line goes out once it reads differently.
type FactsLine = { text: string; isPartial: boolean; ctx?: string; account?: Account }

function markSent(line: FactsLine, at: number): void {
  live.lastLine = { at, isPartial: line.isPartial, ctx: line.ctx }
  if (line.account) live.account = line.account
}

// While the compaction is still finishing, the engine's fill can be the one from before it. `origin` is the
// prompt's origin kind, on the line a prompt carries.
async function factsLine($: EngineInterface, isCompacting = false, origin?: string): Promise<FactsLine> {
  const now = await $.clock.now()
  const time = formatLocal(now, live.zone)
  try {
    const { context, rateLimits } = await $.session.usage()
    const tokens = isCompacting ? undefined : context.tokens
    const ctx = contextPart(tokens, context.window, now)
    const borrowedAt = live.sharedPlan && formatLocal(live.sharedPlan.at, live.zone).slice(11, 16)
    const plan = planPart(rateLimits, live.hasReplied, live.sharedPlan, borrowedAt)
    // A login record that cannot be read is no account change, and never costs the line.
    const login = readAccount($).catch(() => undefined)
    const nextWake = $.state.get(usageGuardWake).then(held => held.value, () => undefined)
    const leftAt = awaySince($, live.zone.offsetMinutes)
    const drawn = isDrawnAnywhere($)
    const [wakeHeld, signedIn, since, isDrawn] = await Promise.all([nextWake, login, leftAt, drawn])
    const seen = nextAccount(live.account, signedIn)
    const account = accountText(seen.account, seen.isSwitched)
    const wake = wakePart(now, live.zone.offsetMinutes, wakeHeld)
    const away = awayPart(isDrawn ? since : undefined, origin)
    const text = `${time} | ${ctx.text}${plan.text}${account}${wake}${away}`
    return { text, isPartial: !ctx.isKnown || !plan.isOwn, ctx: ctx.text, account: seen.account }
  } catch {
    return { text: `${time} | ctx unreadable`, isPartial: true }
  }
}

// The newest figures another session recorded, read while this one has none of its own.
async function loadSharedPlan($: EngineInterface): Promise<void> {
  if (!dataDir || live.hasReplied) return
  const text = String(await $.fs.read(`${dataDir}/${SHARED_PLAN_FILE}`).catch(() => ''))
  live.sharedPlan = parseSharedPlan(text, await $.clock.now())
}

// This session's own figures, for the next fresh session to borrow.
async function saveSharedPlan($: EngineInterface): Promise<void> {
  if (!dataDir) return
  try {
    const { rateLimits } = await $.session.usage()
    if (rateLimits.length === 0) return
    await $.fs.write(`${dataDir}/${SHARED_PLAN_FILE}`, sharedPlanText(rateLimits, await $.clock.now()))
  } catch {
    // The next turn records them.
  }
}

const BUDGETS_EVERY_MS = 5_000
// How old the newest facts line gets in a long turn before a tool result carries a newer one.
const REFRESH_LINE_AFTER_MS = 10 * 60_000
const DEFAULT_WRAP_UP_AT = 95

// The budgets row (budgets.tsx) reads this; each file names the state with its own literal reference.
const budgets = atom({ plugin: 'session-facts', key: 'budgets' } as const, null)
// Apart from the budgets, so the away row follows its file while the usage cannot be read.
const awayState = atom({ plugin: 'session-facts', key: 'away' } as const, null)
const growthState = atom({ plugin: 'session-facts', key: 'growth' } as const, null)
// Shared by every copy of this module a hot reload leaves running, unlike `live`.
const lastReply = atom({ plugin: 'session-facts', key: 'lastReply' } as const, null)
// The other mods' own state, read never written: undefined while that mod is not loaded.
const usageGuardWake = { plugin: 'usage-guard', key: 'wake' } as const
const tasksCompactLine = { plugin: 'tasks', key: 'compactLine' } as const

const live: {
  zone: Zone
  window?: Window
  // Where a turn's end may compact the session, as the tasks mod publishes it, while the compaction point is known.
  compactLine?: number
  // The set-up this load ran or is running, which every caller waits for.
  setUp?: Promise<void>
  lastResponseAt?: number
  // A response came in this process (the remembered `lastResponseAt` may be from before it).
  hasReplied: boolean
  // The main conversation's last compaction.
  compaction?: Compaction
  planWarnAt: number
  cacheWarnMinutes: number
  // The configured cache lifetime, and the one the countdown runs on (5 min once a miss proves it).
  cacheTtlMs: number
  cacheLifetimeMs: number
  // The lifetime came from the transcript or Claude Code: the guess from misses no longer moves it.
  isLifetimeRead: boolean
  cacheCheck?: CacheCheck
  // The main conversation's cache as Claude Code reports it at the newest reading; absent on a version that
  // reports none, and before the session's first response.
  reportedCache?: SessionPromptCache
  // The context size Claude Code's idle compaction starts at.
  idleCompactMinTokens: number
  // The reply the mod's own idle compaction last ran for: once per reply.
  idleTriedFor?: number
  // The setting that lets the mod compact an idle conversation itself.
  isIdleCompactOn: boolean
  // When a main request last reached the API, so the prompt cache was surely warm: a turn that failed before
  // any request (overloaded, a usage limit) completes without touching it.
  lastWarmAt?: number
  // The model of the last response and whether a compaction ran since: either starts the cache over.
  lastModel?: string
  isWindowFresh: boolean
  // Another session's plan figures, borrowed until this one replies.
  sharedPlan?: SharedPlan
  // When the newest facts line went out, whether it had a figure to improve on, and the context text it showed.
  lastLine?: { at: number; isPartial: boolean; ctx?: string }
  // The signed-in account the newest facts line showed.
  account?: Account
} = {
  zone: UTC,
  planWarnAt: 75,
  cacheWarnMinutes: 10,
  cacheTtlMs: 60 * 60_000,
  cacheLifetimeMs: 60 * 60_000,
  isLifetimeRead: false,
  idleCompactMinTokens: IDLE_COMPACT_MIN_TOKENS,
  isIdleCompactOn: true,
  hasReplied: false,
  isWindowFresh: false,
}

// usage-guard's own threshold, so the row turns red where the guard steps in: its settings file first, as
// usage-guard runs from that file over the options it loaded with.
async function readWrapUpAt($: EngineInterface): Promise<number> {
  try {
    const text = String(await $.fs.read(await usageGuardFile($, 'settings.json')))
    const saved = JSON.parse(text) as { wrapUpAt?: unknown }
    // The same test usage-guard puts a saved number through, so both read one level.
    if (typeof saved.wrapUpAt === 'number' && Number.isFinite(saved.wrapUpAt)) return saved.wrapUpAt
  } catch {
    // No settings file, or one that does not parse: the loaded options stand.
  }
  try {
    const configs = (await $.settings.read()).pluginConfigs as Record<string, { options?: { wrapUpAt?: unknown } }>
    return Number(configs?.['usage-guard']?.options?.wrapUpAt) || DEFAULT_WRAP_UP_AT
  } catch {
    return DEFAULT_WRAP_UP_AT
  }
}

async function usageGuardFile($: EngineInterface, name: string): Promise<string> {
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  return `${configured ?? `${home}/.claude`}/mods-data/usage-guard/${name}`.replaceAll('\\', '/')
}

// The line the tasks mod publishes, kept only while the compaction point it is a share of is known: measured
// against the whole window it would mark a fill where nothing compacts.
async function readCompactLine($: EngineInterface): Promise<number | undefined> {
  const held = await $.state.get(tasksCompactLine).then(state => state.value, () => undefined)
  live.compactLine = typeof held === 'number' && live.window?.compactsAt ? held : undefined
  return live.compactLine
}

async function readPausedUntil($: EngineInterface): Promise<number | undefined> {
  try {
    const file = await usageGuardFile($, 'pause.json')
    const pause = JSON.parse(String(await $.fs.read(file))) as { status?: string; wakeAt?: number }
    return pause.status === 'active' ? pause.wakeAt : undefined
  } catch {
    return undefined
  }
}

// The countdown runs to the expiry Claude Code reports, or else from the last response. A compaction since
// then starts the cache over by design, so the countdown waits for the next response.
function cacheTimes(tokens: number | undefined): Pick<Budgets, 'cacheExpiresAt' | 'idleCompactAt'> {
  if (live.lastResponseAt === undefined || live.isWindowFresh) return {}
  const { lastResponseAt, cacheLifetimeMs, reportedCache } = live
  const expiresAt = reportedCache?.expiresAt ?? lastResponseAt + cacheLifetimeMs
  // A report without an expiry holds nothing cached to compact before; the row still counts from the reply.
  if (reportedCache && reportedCache.expiresAt === undefined) return { cacheExpiresAt: expiresAt }
  return {
    cacheExpiresAt: expiresAt,
    idleCompactAt: idleCompactAt(expiresAt - cacheLifetimeMs, cacheLifetimeMs, tokens, live.idleCompactMinTokens),
  }
}

// What Claude Code reports about the cache replaces the transcript read and the guess from misses. Before the
// first response it reports nothing, and the lifetime known so far stands.
function noteReportedCache(cache: SessionPromptCache | undefined): void {
  live.reportedCache = cache
  if (!cache) return
  live.cacheLifetimeMs = reportedLifetime(cache.ttl)
  live.isLifetimeRead = true
}

// Puts the last saved length of the session on screen on its line. Its id can move with no session.start (a
// /clear, a resume inside the process), so every refresh of the rows asks again, and reads once per session.
async function restoreGrowth($: EngineInterface): Promise<void> {
  const id = await $.session.id()
  if (!dataDir || (await read($, growthState))?.sessionId === id) return
  const text = await $.fs.read(`${dataDir}/${id}.fresh.json`).catch(() => '')
  const reading = parseFreshStart(String(text))?.growth ?? null
  await update($, growthState, held => (held?.sessionId === id ? held : { sessionId: id, reading }))
}

async function refreshRows($: EngineInterface): Promise<void> {
  await Promise.all([refreshAway($), refreshBudgets($), restoreGrowth($).catch(() => undefined)])
}

async function refreshAway($: EngineInterface): Promise<void> {
  const since = await awaySince($, live.zone.offsetMinutes)
  await update($, awayState, () => since ?? null).catch(() => undefined)
}

async function refreshBudgets($: EngineInterface): Promise<void> {
  try {
    const readFor = live.lastResponseAt
    const [usage, wrapUpAt, compactLine] = await Promise.all([
      $.session.usage(),
      readWrapUpAt($),
      readCompactLine($),
    ])
    const { context, rateLimits } = usage
    // A reply that landed during the reading made it older than that reply: it must not bring back an old expiry.
    if (live.lastResponseAt === readFor) noteReportedCache(usage.promptCache)
    const next: Budgets = {
      tokens: context.tokens,
      size: live.window?.size ?? context.window,
      compactsAt: live.window?.compactsAt,
      compactLine,
      compactedAt: live.compaction?.at,
      limits: rateLimits.map(limit => ({
        kind: limit.kind,
        percentUsed: limit.percentUsed,
        resetsAt: limit.resetsAt ? Date.parse(limit.resetsAt) : undefined,
      })),
      ...cacheTimes(context.tokens),
      cacheCheck: live.cacheCheck,
      offsetMinutes: live.zone.offsetMinutes,
      planWarnAt: live.planWarnAt,
      wrapUpAt,
      cacheWarnMinutes: live.cacheWarnMinutes,
    }
    await update($, budgets, () => next)
  } catch {
    // The row keeps its last reading.
  }
}

// Claude Code 2.1.293 no longer compacts an idle conversation itself (mods NOTES, 2026-10-07): a minute
// past its time, with no compaction since the last reply, the mod does, once per reply. Only from the
// timer, never a hook or a command, and only for a reply this process saw: a session resumed or
// reloaded is in use again. The engine refuses it while a turn runs; the next reply starts over.
async function idleCompact($: EngineInterface): Promise<void> {
  if (!live.isIdleCompactOn || !live.hasReplied) return
  const shown = await read($, budgets)
  if (!shown) return
  // The times from the reply as it stands now, never the row's last reading, which may be stale; only the
  // size comes from the row.
  const now = await $.clock.now()
  const { idleCompactAt: idleAt, cacheExpiresAt: expiresAt } = cacheTimes(shown.tokens)
  if (!isIdleCompactDue(now, idleAt, expiresAt, live.lastResponseAt, live.idleTriedFor)) return
  // Only while the cache is still warm from a request that reached the API: compacting a cold one pays for
  // the whole conversation again.
  if (live.lastWarmAt === undefined || now >= live.lastWarmAt + live.cacheLifetimeMs) return
  if (!(await isAutoCompactOn($))) return
  // A usage-guard pause since the reply: usage-guard decides whether to compact for it, and the next reply
  // after the wake starts the count over.
  const wakeAt = await readPausedUntil($)
  if (wakeAt !== undefined && wakeAt > (live.lastResponseAt ?? 0)) return
  // A hot reload leaves this module's timer running beside the new one's: go on only while the memory file of
  // the reply's session still holds this reply, which every newer reply in that session rewrites, and while no
  // copy of the module has recorded a later reply in another session.
  const saved = memoryFile ? parseMemory(String(await $.fs.read(memoryFile).catch(() => ''))) : undefined
  if (saved?.lastResponseAt !== live.lastResponseAt) return
  const last = await read($, lastReply)
  if (last?.at !== live.lastResponseAt) return
  // A compaction any module started since the reply, and one this module started during the reads above.
  if ((await compactionStartedAt($)) >= (live.lastResponseAt ?? 0)) return
  // The compaction acts on the session open now, so the last read makes sure the reply was in that one.
  if ((await $.session.id()) !== last?.sessionId) return
  if (live.idleTriedFor === live.lastResponseAt) return
  live.idleTriedFor = live.lastResponseAt
  await $.session.compact().catch(() => undefined)
}

// The person's own off switches for automatic compaction: `DISABLE_AUTO_COMPACT` or `DISABLE_COMPACT`, or
// auto-compact turned off in /config (`autoCompactEnabled`, kept in the global config, not the settings), or
// idle compaction alone turned off (`"idleCompaction": false` in the settings, Claude Code 2.1.299+).
async function isAutoCompactOn($: EngineInterface): Promise<boolean> {
  const isSet = (value: string | undefined) => Boolean(value) && !/^(0|false)$/i.test(value ?? '')
  if (isSet(await $.env.get('DISABLE_AUTO_COMPACT').catch(() => undefined))) return false
  if (isSet(await $.env.get('DISABLE_COMPACT').catch(() => undefined))) return false
  const settings = (await $.settings.read().catch(() => ({}))) as {
    autoCompactEnabled?: unknown
    idleCompaction?: unknown
  }
  if (settings.autoCompactEnabled === false || settings.idleCompaction === false) return false
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const file = configured ? `${configured}/.claude.json` : `${home}/.claude.json`
  // The engine writes its global config at first start: one that cannot be read or parsed (another session
  // rewriting it, a lock) may hold the off switch, so the mod stays out.
  try {
    const config = JSON.parse(String(await $.fs.read(file.replace(/\\/g, '/')))) as { autoCompactEnabled?: unknown }
    return config.autoCompactEnabled !== false
  } catch {
    return false
  }
}

// The first request after a prompt is the one a cold cache makes pay for the whole conversation.
// `at` is when it was sent: the API judged the cache then, not once the reply was done.
function noteCache(usage: TurnUsage, at: number, lifetimeMs: number): void {
  const sinceLastMs = live.lastResponseAt === undefined ? undefined : at - live.lastResponseAt
  const isModelChange = live.lastModel !== undefined && live.lastModel !== usage.model
  const isFreshWindow = live.isWindowFresh || isModelChange
  const { isLifetimeRead } = live
  live.cacheCheck = checkCache(usage, { at, sinceLastMs, lifetimeMs, isFreshWindow, isLifetimeRead })
  if (!live.isLifetimeRead)
    live.cacheLifetimeMs = nextLifetime(live.cacheCheck, sinceLastMs, live.cacheLifetimeMs, live.cacheTtlMs)
  live.lastModel = usage.model
  live.isWindowFresh = false
}

// The lifetime the API wrote the cache with, read off the transcript once the turn is on disk;
// the guess from misses stands while the transcript cannot be read.
async function readLifetime($: EngineInterface, transcript: string): Promise<void> {
  try {
    const { exitCode, stdout } = await $.process.run([...READ_CACHE_LINES, transcript], { timeoutMs: 5_000 })
    const written = exitCode === 0 ? writtenLifetime(stdout) : undefined
    if (written === undefined) return
    live.cacheLifetimeMs = written
    live.isLifetimeRead = true
    await saveMemory($)
    await refreshRows($)
  } catch {
    // The countdown keeps the lifetime it had.
  }
}

// This session's compaction marker, its path worked out on demand: a module a hot reload loaded may not
// be set up, and still has to tell the other one that a compaction started.
async function compactionMarker($: EngineInterface): Promise<string | undefined> {
  try {
    const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
    const dir = `${configured ?? `${home}/.claude`}/mods-data/session-facts`.replaceAll('\\', '/')
    return `${dir}/${await $.session.id()}.compact.json`
  } catch {
    return undefined
  }
}

// When the newest compaction of this session started, by any module; 0 when none is recorded.
async function compactionStartedAt($: EngineInterface): Promise<number> {
  const file = await compactionMarker($)
  try {
    return Number(JSON.parse(String(file ? await $.fs.read(file) : '{}')).startedAt) || 0
  } catch {
    return 0
  }
}

// The mod's data folder, and in it the cache memory of the session that got the last reply; unknown until the
// folder is ready.
let dataDir: string | undefined
let memoryFile: string | undefined

async function prepareMemory($: EngineInterface): Promise<void> {
  try {
    const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
    const dir = `${configured ?? `${home}/.claude`}/mods-data/session-facts`.replaceAll('\\', '/')
    const id = await $.session.id()
    const sweep = ['node', `${$.plugin.root}/${SWEEP_SCRIPT}`, dir, id]
    const { exitCode } = await $.process.run(sweep, { timeoutMs: 10_000 })
    if (exitCode !== 0) return
    dataDir = dir
    memoryFile = `${dir}/${id}.json`
  } catch {
    // The memory stays off; the countdown starts over after a reload, as before.
  }
}

// A reload forgets the last reply; without it the countdown hides and a break right after reads as
// a fresh start. So the facts the cache check needs are read back on set-up, when not already known.
async function restoreMemory($: EngineInterface): Promise<void> {
  if (!memoryFile || live.lastResponseAt !== undefined) return
  const saved = parseMemory(String(await $.fs.read(memoryFile).catch(() => '')))
  if (!saved) return
  live.lastResponseAt = saved.lastResponseAt
  live.cacheLifetimeMs = saved.lifetimeMs
  live.isLifetimeRead = saved.isLifetimeRead
  live.lastModel = saved.lastModel
  live.cacheCheck = saved.check
}

async function saveMemory($: EngineInterface): Promise<void> {
  if (!memoryFile || live.lastResponseAt === undefined) return
  const { lastResponseAt, cacheLifetimeMs: lifetimeMs, isLifetimeRead, lastModel, cacheCheck: check } = live
  const text = JSON.stringify({ lastResponseAt, lifetimeMs, isLifetimeRead, lastModel, check })
  await $.fs.write(memoryFile, text).catch(() => undefined)
}

// Written here and drawn by budgets.tsx: the card suggesting a fresh session, until it is dismissed.
const freshStart = atom({ plugin: 'session-facts', key: 'freshStart' } as const, null)

// When the main conversation's current turn began: a task finished since then makes its end a break.
let turnStartedAt: number | undefined

// The id of the session that last ended in this process: its id still reads as current while the
// session.end hooks run.
let endedSession: string | undefined

/**
 * Reads how far the session has grown since the last reading and, once a new level is crossed and the
 * work is at a break, puts up the card. A level crossed mid-work waits for a later turn's end.
 */
async function checkFreshStart($: EngineInterface, transcript: string): Promise<void> {
  if (!dataDir) return
  const id = await $.session.id()
  const file = `${dataDir}/${id}.fresh.json`
  const saved = parseFreshStart(String(await $.fs.read(file).catch(() => '')))
  const from = [String(saved?.growth.offset ?? 0), String(saved?.growth.compactions ?? 0)]
  const reader = ['node', `${$.plugin.root}/${GROWTH_SCRIPT}`, transcript, ...from]
  const run = await $.process.run(reader, { timeoutMs: 60_000 })
  const growth = run.exitCode === 0 ? parseGrowth(run.stdout) : undefined
  if (!growth) return
  const shown = saved?.shown ?? NOTHING_SHOWN
  const due = dueLevels(growth, shown)
  // Each mod keeps its session files in its own folder beside this one.
  const modsData = dataDir.slice(0, dataDir.lastIndexOf('/'))
  const other = (file: string) => $.fs.read(`${modsData}/${file}`).then(String, () => '')
  const isAtBreak =
    due !== undefined &&
    isBreak(
      await other(`ci-watch/${id}.json`),
      await other(`ci-watch/${id}.runs.json`),
      await other(`tasks/${id}.json`),
      turnStartedAt,
    )
  // A session that ended while the reader ran (a /clear) is not the one on screen: its card waits, still
  // due, for that session's next break.
  const isOnScreen = endedSession !== id && (await $.session.id()) === id
  if (isOnScreen) await update($, growthState, () => ({ sessionId: id, reading: growth }))
  const isShowing = isAtBreak && isOnScreen
  if (isShowing) {
    const text = noticeText(growth, await $.clock.now())
    await update($, freshStart, () => text)
  }
  await $.fs.write(file, JSON.stringify({ growth, shown: isShowing ? due : shown })).catch(() => undefined)
}

// A hot reload starts the module over without a new session.start, so the
// first prompt after one sets up too.
async function setUp($: EngineInterface): Promise<void> {
  // The settings file first, so a set-up after a reload never runs on the options the module loaded with.
  // One that cannot be read never costs the set-up: the loaded options stand.
  await readSettings($).catch(() => undefined)
  live.zone = await readZone($)
  live.window = await readWindow($)
  const idleMin = await $.env.get('CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS').catch(() => undefined)
  live.idleCompactMinTokens = idleCompactMin(idleMin)
  await prepareMemory($)
  await restoreMemory($)
  await refreshRows($)
  $.clock.every(HOUR_MS, () => {
    void readZone($).then(read => {
      live.zone = read
    })
  })
  $.clock.every(BUDGETS_EVERY_MS, () => void refreshRows($).then(() => idleCompact($)).catch(() => undefined))
}

// The set-up of this load, started by the first caller. One that comes while it runs waits for the same one, so no
// facts line goes out on the default zone and window. One that fails leaves the defaults for its callers, which the
// line names as unread, and starts again with the next caller.
function whenSetUp($: EngineInterface): Promise<void> {
  live.setUp ??= setUp($).catch(() => {
    live.setUp = undefined
  })
  return live.setUp
}

// The settings file at set-up (the session's start, or the first prompt after a reload), before any tool
// call: the settings module follows it from there. Read here, since an engine handle is never passed into another file.
async function readSettings($: EngineInterface): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const config = (givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))) ?? `${home}/.claude`
  const file = await $.fs.read(`${config}/mods-data/session-facts/settings.json`.replace(/\\/g, '/')).catch(() => '')
  const manifest = (dir: string) => $.fs.read(`${$.plugin.root}${dir}/plugin.json`)
  applyFile(String(file), String(await manifest('/.claude-plugin').catch(() => manifest('').catch(() => ''))))
}

// A main turn's start and end; a subagent's turns run inside or after main's and count for neither.
function registerTurns(on: Parameters<Register>[0]): void {
  // A prompt can arrive while a turn still runs, so a main turn's start is read here, not at the prompt.
  on('turn.start', async ($, e, next) => {
    if ((e as { agentId?: string }).agentId === undefined) turnStartedAt = await $.clock.now()
    return next(e)
  })

  // A compaction later in a turn starts the cache over for that turn only; by its end the cache is warm.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // A subagent's turn end is not a reply of main's: main's cache still runs from main's last reply.
    if (e.agentId !== undefined) return result
    // Both read before either is set, so a save that runs meanwhile never puts this reply in the last one's file.
    const at = await $.clock.now()
    const sessionId = await $.session.id().catch(() => undefined)
    live.isWindowFresh = false
    live.hasReplied = true
    live.lastResponseAt = at
    // A /clear moves the session's id without setting the mod up again, so each reply names its own file.
    memoryFile = dataDir && sessionId ? `${dataDir}/${sessionId}.json` : undefined
    // With the id unread there is no file and no record, so the idle compaction stays out until the next reply.
    await update($, lastReply, () => (sessionId ? { sessionId, at } : null)).catch(() => undefined)
    // A reading from before this reply holds an older expiry: the countdown runs from the reply until a new one.
    live.reportedCache = undefined
    live.sharedPlan = undefined
    await saveMemory($)
    await saveSharedPlan($)
    await refreshRows($)
    return result
  })
}

export const register: Register = (on, options) => {
  registerBudgetsView(on)
  // The settings come from the mod's own file over the loaded options, read again as it changes.
  settings(on, options, values => {
    live.planWarnAt = Number(values.planWarnAt ?? 75)
    live.isIdleCompactOn = values.idleCompact !== false
    live.cacheWarnMinutes = Number(values.cacheWarnMinutes ?? 10)
    const ttlMs = Number(values.cacheTtlMinutes ?? 60) * 60_000
    // A new TTL starts the countdown over until a response tells the session's own lifetime. The file is
    // applied again every minute: an unchanged TTL leaves a lifetime the responses already pointed to.
    if (ttlMs !== live.cacheTtlMs && !live.isLifetimeRead) live.cacheLifetimeMs = ttlMs
    live.cacheTtlMs = ttlMs
  })

  // A /clear goes on in the same process under a new session id, so the old session's card goes with it.
  on('session.end', async ($, e, next) => {
    endedSession = e.sessionId
    await update($, freshStart, () => null)
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const description = 'The budgets row and the facts line on every prompt'
    await $.command.register({ name: 'session-facts', description, argumentHint: HINT }).catch(() => undefined)
    live.setUp = undefined
    await whenSetUp($)
    return next(e)
  })

  // `/session-facts [help | settings | phone]`; any other argument, or none, gets the help.
  on('command.run', { command: 'session-facts' }, async ($, e) => {
    // Typed with no word over Remote Control (the phone, the web, Desktop viewing a CLI session), where no
    // row draws: the bare command answers with the phone text.
    const verb = e.args.trim() || (e.origin?.kind === 'bridge' ? 'phone' : '')
    if (verb === 'phone') {
      await refreshRows($)
      const [shown, since, growth] = await Promise.all([
        read($, budgets),
        read($, awayState),
        growthOnScreen($),
      ])
      const text = phoneText(shown, await $.clock.now(), since, growth)
      return { text: `${text}\n/session-facts help for more` }
    }
    if (verb !== 'settings') return { text: HELP }
    await $.ui.open({ id: SETTINGS_PANE, title: 'Session facts settings', focus: true })
    return { text: 'Opened the session-facts settings.' }
  })

  // A Desktop session starts with no surface; the row fills in once the app attaches.
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    const hadSetUp = live.setUp !== undefined
    await whenSetUp($)
    if (hadSetUp) await refreshRows($)
    return result
  })

  // The main conversation's turn is over and written down; a subagent stops through SubagentStop.
  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    if (e.transcript_path) {
      if (!live.reportedCache) void readLifetime($, e.transcript_path)
      void checkFreshStart($, e.transcript_path).catch(() => undefined)
    }
    return result
  })

  // Main's own requests only; a subagent keeps a cache of its own.
  on('turn.step', async function* ($, e, next) {
    const sentAt = await $.clock.now()
    // The lifetime the cache was written with: a reading during the request may already name the next one.
    const lifetimeMs = live.cacheLifetimeMs
    const result = yield* next(e)
    if (e.agentId === undefined && e.index === 0 && result.usage) noteCache(result.usage, sentAt, lifetimeMs)
    // Only a request that read or wrote the cache keeps it warm: with caching off there is none to keep.
    const used = result.usage
    const cached = used && (used.cache_read_input_tokens ?? 0) + (used.cache_creation_input_tokens ?? 0)
    if (e.agentId === undefined && cached) live.lastWarmAt = sentAt
    return result
  })

  registerTurns(on)

  on('prompt.submit', async ($, e, next) => {
    await whenSetUp($)
    // Settings can change mid-session; the fresh reading lands next prompt.
    void readWindow($).then(read => {
      live.window = read ?? live.window
    })
    void refreshRows($)
    await loadSharedPlan($)
    const line = await factsLine($, false, promptOrigin(e))
    markSent(line, await $.clock.now())
    const fact =
      `[session-facts] ${line.text} | ` + 'base every time-of-day reference and every State line figure on THIS line'
    return next({ ...e, context: [...(e.context ?? []), fact] })
  })

  // The prompt's line is read before the first response: a fresh session's has no figures of its own, every
  // response of the turn grows the context past it, and in a long turn its time falls behind. So once the figures
  // are in, the context text reads differently, or the line is a while old, a newer one rides on the next tool
  // result of main's turn. A parallel batch reads one context, so only its first result carries the line.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined || 'deny' in result || !live.lastLine) return result
    const now = await $.clock.now()
    const line = await factsLine($)
    // Read after the last await, so results run side by side see the line the first of them sent.
    const last = live.lastLine
    const isOld = now - last.at >= REFRESH_LINE_AFTER_MS
    const isNewer = !line.isPartial && (last.isPartial || line.ctx !== last.ctx)
    if (!isOld && !isNewer) return result
    markSent(line, now)
    const fact = `[session-facts] ${line.text} | newer than the prompt's line: base the State line on THIS line`
    return { ...result, context: [...(result.context ?? []), fact] }
  })

  // The turn that compacts goes on with no prompt and so no facts line, so one
  // follows the summary; the row and later lines carry the mark for a quarter hour.
  on('session.compact', async ($, e, next) => {
    // A compaction that has started already counts for this reply: the mod never starts a second one
    // while it runs.
    if (e.agentId === undefined && e.trigger !== 'precompute') {
      live.idleTriedFor = live.lastResponseAt
      const marker = await compactionMarker($)
      const text = JSON.stringify({ startedAt: await $.clock.now() })
      if (marker) await $.fs.write(marker, text).catch(() => undefined)
    }
    const result = await next(e)
    if (e.agentId !== undefined || e.trigger === 'precompute') return result
    // `skip` tells the two result shapes apart: past it, the result is a compaction that
    // stands, whose `messages` the types guarantee.
    if (result.skip !== undefined || result.messages.length === 0) return result
    live.compaction = { at: await $.clock.now() }
    live.isWindowFresh = true
    const line = await factsLine($, true)
    markSent(line, live.compaction.at)
    const fact =
      `[session-facts] ${line.text} | ` +
      'every figure in the summary above is from before the compaction; base the State line on THIS line'
    const time = shortLocal(live.compaction.at, live.zone.offsetMinutes).slice(4)
    const [summary, rest] = [result.messages.slice(0, 1), result.messages.slice(1)]
    const kept = rest.map(message => withStaleState(message, time))
    return { ...result, messages: [...summary, { role: 'user', text: fact, toolUses: [] }, ...kept] }
  })
}
