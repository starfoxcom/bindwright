import type { On, SessionCompactResult, SessionContextUsage, SessionRateLimit } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { mock } from 'claude-code/testing'
import type { Pause } from '../hooks/plan'
import { CLAIM } from '../hooks/plan'
import { REFRESH_MS } from '../hooks/register'
import { READ_ZONE } from '../hooks/texts'

// The faked engine every usage-guard hook test runs in, and the helpers that read it.

// The stop list is the user's own, and the mod under test loads that copy of rules.ts, so the lookup is
// tested with a table of its own and the hook tests expect exactly what the list names for the test project.
// The mod's own node calls are told apart by their script, so a user's `node ...` stop command still counts.
const MKDIR_SCRIPT = 'require("fs").mkdirSync(process.argv[1],{recursive:true})'
const isOwnCall = (argv: readonly string[]) =>
  argv[0] === 'node' && argv[1] === '-e' && [READ_ZONE[2], CLAIM, MKDIR_SCRIPT].includes(argv[2] ?? '')
export const stopsRun = (seen: World) => seen.runs.filter(argv => !isOwnCall(argv))

// 2026-10-02 17:00 UTC; the 5-hour window resets at 19:00 UTC.
export const NOW = Date.UTC(2026, 9, 2, 17, 0, 0)
export const RESET = '2026-10-02T19:00:00.000Z'
export const WAKE = Date.parse(RESET) + 2 * 60_000
export const PAUSE_FILE = 'C:/Users/me/.claude/mods-data/usage-guard/pause.json'
export const CARD_FILE = 'C:/Users/me/.claude/mods-data/usage-guard/card.json'
export const TASKS_DIR = 'C:/Users/me/.claude/mods-data/tasks'
export const ARMS_DIR = 'C:/Users/me/.claude/mods-data/usage-guard/arms'
export const ARM_FILE = `${ARMS_DIR}/sess-a.json`
export const CLAIMS_DIR = 'C:/Users/me/.claude/mods-data/usage-guard/claims'
export const KEY = String(Date.parse(RESET))
export const SUMMARY =[{ role: 'user' as const, text: 'summary', toolUses: [] }]

export type World = {
  files: Map<string, string>
  runs: string[][]
  commands: { command: string; args?: string }[]
  prompts: string[]
  clock: ReturnType<typeof mock.clock>
  limits: SessionRateLimit[]
  /** The claim folders the helper made (`mkdir` wins once per name). */
  claims: Set<string>
  sessionId: string
  /** Runs as a claim is made: another session acting meanwhile. */
  duringClaim?: (name: string) => void
  /** Claims whose helper fails (exits non-zero) and writes nothing. */
  failClaims?: Set<string>
  context: SessionContextUsage
  /** The instructions of each compaction asked for. */
  compactions: (string | undefined)[]
  /** What a compaction answers; an Error makes the engine refuse it, and a promise keeps it running until settled. */
  compactResult: SessionCompactResult | Error | Promise<SessionCompactResult>
  /** A main turn has started and not completed: the engine refuses a compaction meanwhile. */
  isTurnOpen?: boolean
  /** Every text the status line was given, undefined for a cleared one. */
  statuses: (string | undefined)[]
  /** The notes the mod put in the transcript, and the notifications it raised. */
  notices: string[]
  notified: string[]
  /** The published next wake, and what it was at each prompt the mod submitted, in order. */
  wake?: unknown
  wakesAtPrompt: unknown[]
  /** The engine refuses the command's registration, as it may after a reload. */
  refuseRegister?: boolean
  /** The tasks mod keeps its lists here; without it the folder cannot be listed. */
  hasTasksMod?: boolean
  /** How many of the next attempts to make the arms folder fail; a write into it fails until one works. */
  mkdirFailures?: number
  /** The mod's manifest as the main module reads it beside its settings file; none by default. */
  manifest?: string
  isArmsDirMissing?: boolean
  /** Runs inside each file read, before it returns: something else acting while the mod waits on it. */
  duringRead?: (path: string) => unknown
  /** The Claude Code release the session reports, 2.1.330 by default; `null` for a build that cannot say. */
  version?: string | null
  /**
   * Each file's version, as Claude Code 2.1.334 and later reports it: set it to have `fs.stat` answer a version
   * and a write with `ifVersion` land only at that version (0: only while absent). Every write that lands moves
   * it on; without it, `fs.stat` answers none and a write ignores the condition, as an earlier build does.
   */
  versions?: Map<string, number>
  /** A file every write of which fails, as a full disk or a refused permission does. */
  failWrite?: string
}

/** Another session writing a file, as a write that lands moves its version on. */
export function writeElsewhere(seen: World, path: string, text: string): void {
  const standing = seen.files.has(path) ? (seen.versions?.get(path) ?? 1) : 0
  seen.files.set(path, text)
  seen.versions?.set(path, standing + 1)
}

function versionOf(seen: World) {
  if (seen.version === null) throw new TypeError('$.session.version is not a function')
  const base = seen.version ?? '2.1.330'
  return { value: { version: base, base, builtAt: '2026-11-01T00:00:00Z' } } as never
}

// The fake clock fires the card's 2-second refresh 30 times a simulated minute, so a jump of hours takes
// seconds of real time, and the kit lets go of any wait held past ten. Once a minute keeps every hour-long
// jump well inside that.
const TEST_REFRESH_MS = 60_000

type AnyOn = (event: string, ...rest: unknown[]) => unknown
type EveryHook = ($: unknown, e: { ms: number }, next: unknown) => unknown

// The kit takes one hook per event, so the mock clock's own answer to `clock.every` is wrapped instead.
function withSlowRefresh(on: On): On {
  const register = on as unknown as AnyOn
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.every') return register(event, ...rest)
    const hook = rest.pop() as EveryHook
    const slowed: EveryHook = ($, e, next) => hook($, e.ms === REFRESH_MS ? { ...e, ms: TEST_REFRESH_MS } : e, next)
    return register(event, ...rest, slowed)
  }) as unknown as On
}

export function world(on: On, root = 'C:/Repos/my-game'): World {
  const seen: World = {
    files: new Map(),
    runs: [],
    commands: [],
    prompts: [],
    clock: mock.clock(withSlowRefresh(on), { now: NOW }),
    limits: [{ kind: 'five_hour', percentUsed: 40, resetsAt: RESET }],
    claims: new Set(),
    sessionId: 'sess-a',
    // 10% of a 1M compaction window: below the default 35%.
    context: { window: 1_000_000, tokens: 100_000, breakdown: { rawMaxTokens: 1_000_000 } as never },
    compactions: [],
    compactResult: { messages: SUMMARY, tokensBefore: 400_000, tokensAfter: 30_000 },
    statuses: [],
    notices: [],
    notified: [],
    wakesAtPrompt: [],
  }
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  const key = (path: string) => path.replaceAll('\\', '/')
  on('fs.read', async ($, e) => {
    const isManifest = key(e.path).endsWith('/.claude-plugin/plugin.json')
    const text = isManifest ? seen.manifest : seen.files.get(key(e.path))
    await seen.duringRead?.(key(e.path))
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.list', ($, e) => {
    // The saved arms, as files: what a later session in the project looks through for a missed one.
    if (key(e.path) === ARMS_DIR) {
      const inside = [...seen.files.keys()].filter(p => p.startsWith(`${ARMS_DIR}/`))
      const names = inside.map(p => p.slice(ARMS_DIR.length + 1))
      return { value: names.map(name => ({ name, kind: 'file', size: 0, mtimeMs: 0 })) as never }
    }
    // The claim folders: the ones the helper made, and any a file was written into.
    if (key(e.path) === CLAIMS_DIR) {
      const inside = [...seen.files.keys()].filter(p => p.startsWith(`${CLAIMS_DIR}/`))
      const names = new Set([...seen.claims, ...inside.map(p => p.slice(CLAIMS_DIR.length + 1).split('/')[0])])
      return { value: [...names].map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 0 })) as never }
    }
    if (!seen.hasTasksMod || key(e.path) !== TASKS_DIR) throw new Error('ENOENT')
    return { value: [] as never }
  })
  fakeWrites(on, seen)
  on('process.run', ($, e) => processRun(seen, e.argv))
  on('session.id', () => ({ value: seen.sessionId }))
  on('session.version', () => versionOf(seen))
  on('session.root', () => ({ value: root }))
  on('turn.start', ($, e) => {
    if (e.agentId === undefined) seen.isTurnOpen = true
    return { turnId: e.turnId }
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: seen.context, rateLimits: seen.limits } }))
  on('session.compact', ($, e) => {
    if (seen.isTurnOpen) throw new Error('a turn is running')
    if (isInTurnHook) throw new Error("not from a turn's own hook")
    seen.compactions.push(e.instructions)
    if (seen.compactResult instanceof Error) throw seen.compactResult
    return seen.compactResult
  })
  on('command.register', ($, e) => {
    if (seen.refuseRegister) throw new Error('already registered')
    registered.push(e)
    return { value: { command: e.name } as never }
  })
  on('command.run', ($, e) => {
    seen.commands.push({ command: e.command, args: e.args })
    return {}
  })
  on('tool.register', ($, e) => {
    tools.push(e.name)
    return { value: { tool: `mcp__usage-guard__${e.name}` } as never }
  })
  on('prompt.submit', async ($, e) => {
    seen.prompts.push(e.text)
    // The next wake as another mod reads it while the prompt goes out, as session-facts builds its line then.
    seen.wakesAtPrompt.push(seen.wake)
    return { text: e.text }
  })
  recordSays(on, seen)
  // What core draws above the prompt; the card draws above it.
  on('ui.render', () => ({ type: 'Box', children: [] }) as never)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('turn.complete', ($, e) => {
    if (e.agentId === undefined) seen.isTurnOpen = false
    return { text: '' }
  })
  // Core's shape: an edit carries no read-only mark; a read carries isReadOnly: true.
  on('tool.call', { tool: 'Edit' }, () => ({ result: {} as never }) as never)
  on('tool.call', { tool: 'Read' }, () => ({ result: {} as never, isReadOnly: true }) as never)
  return seen
}

// File writes and stats, with the version a build from 2.1.334 keeps per file when `versions` is set.
function fakeWrites(on: On, seen: World): void {
  const key = (path: string) => path.replaceAll('\\', '/')
  on('fs.write', ($, e) => {
    if (seen.isArmsDirMissing && key(e.path).includes('/arms/')) throw new Error('ENOENT')
    const path = key(e.path)
    if (path === seen.failWrite) throw new Error('EACCES')
    const standing = seen.files.has(path) ? (seen.versions?.get(path) ?? 1) : 0
    const isConditional = seen.versions !== undefined && e.ifVersion !== undefined
    if (isConditional && e.ifVersion !== standing) return { value: { isSet: false, version: standing } as never }
    writeElsewhere(seen, path, e.text)
    return { value: (isConditional ? { isSet: true, version: standing + 1 } : undefined) as never }
  })
  on('fs.stat', ($, e) => {
    const text = seen.files.get(key(e.path))
    if (text === undefined) throw new Error('ENOENT')
    const version = seen.versions && (seen.versions.get(key(e.path)) ?? 1)
    return { value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false, version } as never }
  })
}

// What the mod tells the person: the status line, its notes in the transcript and its notifications.
function recordSays(on: On, seen: World): void {
  on('ui.toast', () => {
    throw new Error('usage-guard must not use the toast')
  })
  on('ui.status', ($, e) => {
    seen.statuses.push(e.text)
    return { value: undefined }
  })
  on('session.append', ($, e, next) => {
    const [part] = e.message.content as { text?: string }[]
    if (e.message.type === 'system' && part?.text) seen.notices.push(part.text)
    return next(e)
  })
  // The next wake as published, which another mod reads while a prompt goes out (session-facts builds its line then).
  on('state.set', { plugin: 'usage-guard', key: 'wake' }, ($, e, next) => {
    seen.wake = e.value
    return next(e)
  })
  on('ui.notify', ($, e) => {
    seen.notified.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' } as never }
  })
}

// The engine's process runner as the mod uses it: the time zone, the claim helper and the arms folder.
function processRun(seen: World, argv: readonly string[]) {
  seen.runs.push([...argv])
  let out = argv[0] === 'node' ? '420 America/Phoenix\n' : ''
  if (argv[0] === 'node' && String(argv[2]).includes('mkdirSync')) {
    seen.isArmsDirMissing = (seen.mkdirFailures ?? 0) > 0
    if (seen.isArmsDirMissing) {
      seen.mkdirFailures = (seen.mkdirFailures ?? 0) - 1
      const failed = { exitCode: 1, stdout: '', stderr: 'EPERM', isStdoutTruncated: false, isStderrTruncated: false }
      return { value: failed }
    }
  }
  if (argv[2] === CLAIM) {
    const name = argv[4] ?? ''
    seen.duringClaim?.(name)
    if (seen.failClaims?.has(name)) {
      const failed = { exitCode: 1, stdout: '', stderr: 'EPERM', isStdoutTruncated: false, isStderrTruncated: false }
      return { value: failed }
    }
    out = seen.claims.has(name) ? 'taken\n' : 'won\n'
    seen.claims.add(name)
  }
  return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
}

export async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: 'C:/Repos/my-game', surface: 'terminal', isInteractive: true })
}

// A session only wraps up once it changed something.
export async function doWork($: Engine): Promise<void> {
  await $.tool.call({ tool: 'Edit', file_path: 'C:/Repos/my-game/a.txt', old_string: 'a', new_string: 'b' } as never)
}

// The engine refuses a compaction asked for inside a turn's own hook: only one asked for from a timer runs.
let isInTurnHook = false

export async function endTurn($: Engine): Promise<void> {
  isInTurnHook = true
  try {
    await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' })
  } finally {
    isInTurnHook = false
  }
}

export function pauseOf(seen: World): Pause | undefined {
  const text = seen.files.get(PAUSE_FILE)
  return text === undefined ? undefined : (JSON.parse(text) as Pause)
}

// The resumes this session submitted: the automatic "continue now" prompt, never /start-session.
// An armed wake with nothing pending: one line, no work started.
export function quietWakes(seen: World): string[] {
  return seen.prompts.filter(text => text.startsWith('[usage-guard] ') && text.includes('wait for the person'))
}

// The wrap-ups this session asked the model for: the one-line note, never a skill.
export function wrapUps(seen: World): string[] {
  return seen.prompts.filter(text => text.startsWith('[usage-guard] ') && text.includes('call mcp__usage-guard__note'))
}

export function resumes(seen: World): string[] {
  return seen.prompts.filter(text => text.startsWith('[usage-guard] ') && text.includes('Continue the pending work'))
}

export function cardOf(seen: World): { id: string; text: string; dismissed: boolean } | undefined {
  const text = seen.files.get(CARD_FILE)
  return text === undefined ? undefined : JSON.parse(text)
}

export async function mountCard($: Engine, surface: 'terminal' | 'desktop' = 'terminal') {
  return $.ui.mount({
    plugin: 'usage-guard',
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never,
  })
}

export const registered: { name: string; argumentHint?: string }[] = []
/** The tools the mod registered, by short name. */
export const tools: string[] = []

// The test runner has timers; the mod sandbox's types do not list them.
declare function setTimeout(callback: () => void, ms: number): unknown

/** A short real wait: room for other work to go ahead (a bound, never what a test waits on to pass). */
export function moment(ms = 100): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
