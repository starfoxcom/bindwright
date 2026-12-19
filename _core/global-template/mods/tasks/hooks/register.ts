import type { EngineInterface, Register } from 'claude-code'

import { compactionFill, compactSession, isAutoCompactOff } from './compaction'
import { publishCompactLine } from './compactline'
import {
  ASKED_FLOOR, ciWatchState, compactedText, compactInstructions, compactLine, DEFAULT_COMPACT_AT_PERCENT,
  hasEngineWake, hasPendingWake, hasScheduledWake, isPast, isPauseHolding, keepGoingText, MAX_IDLE_PROMPTS,
  mentionsCompaction, silentWatches, workable,
} from './keepgoing'
import { builtInName, hasBuiltInCreate, hasListTool, registerOwnTools } from './owntools'
import {
  commitRefusal, EDIT_TOOLS, editNote, isAmend, isCommit, noteCommitted, noteListChanged, resetReview,
  commitFolder, isPlainGitSequence,
} from './review'
import { givenDir, applyFile, register as settings, SETTINGS_PANE } from './settings'
import { PANE, phoneText } from './view'
import { COMMAND, HELP, HINT, HOLD_HELP } from './help'
import type { EngineTask, Mirror, TaskArgs } from './mirror'
import {
  ALIVE_EVERY_MS,
  announceText,
  answerTool,
  carriedText,
  importEngineTasks,
  nudgeText,
  openListText,
  openTasks,
  overlapText,
  pickPredecessor,
  staleText,
} from './mirror'

// This mod is the main session's task list: it answers TaskCreate, TaskUpdate,
// TaskList and TaskGet itself from `mods-data/tasks/<session>.json`, so the
// engine's own store (deleted once every task is completed) and its panel under
// the spinner (forced open on every task change) never come into play; the
// mod's band is the one list on screen. Where the session offers no TaskCreate,
// it registers its own four list tools in their place (`owntools.ts`), answered
// the same way. Subagents keep the engine's tools. It
// also allows one task in progress at a time, names stale tasks instead of the
// engine's generic reminder, and asks for a list when a turn grows without one.

const KEEP_TASKS = 50
const SWEEP_DAYS = 14
// A list with nothing left to carry over (handed over, or no open task) goes sooner.
const DONE_SWEEP_DAYS = 7
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'])
const UNCOUNTED_TOOLS = new Set([...TASK_TOOLS, 'ToolSearch', 'TaskStop', 'TaskOutput', 'SendMessage'])
const UNLINK_SCRIPT =
  'const fs=require("fs"),p=require("path");const [d,...names]=process.argv.slice(1);' +
  'for(const n of names){try{fs.unlinkSync(p.join(d,n))}catch{}}'
// Other sessions' lists and alive stamps not written for SWEEP_DAYS go (a done list after DONE_SWEEP_DAYS),
// never the settings; a session resumed after SWEEP_DAYS keeps its own list (`node <plugin root>/
// scripts/sweep.cjs <folder> <this session's id> <days> <doneDays>`; test-helper/sweep.spec.cjs runs it).
export const SWEEP_SCRIPT = 'scripts/sweep.cjs'

const live: {
  mirror?: Mirror
  turn: number
  isTurnRunning: boolean
  toolsThisTurn: number
  sawTaskTool: boolean
  isNudged: boolean
  // Set when a task was started; checked at the next non-task tool call, so a batch that
  // finishes one task and starts the next settles before overlap is judged.
  checkOverlap: boolean
  afterCompact: boolean
  isEngineCleared: boolean
  isAliveStarted: boolean
  // This copy read the settings file itself (at the session's start, or before its first publish).
  isSettingsRead: boolean
  nudgeAfter: number
  keepGoing: boolean
  // The compactAtPercent setting as a share of the auto-compaction point (infinite when off).
  compactAt: number
  // Keep-going prompts sent in a row with no change to the list, and the list's changedAt at the last one.
  idlePrompts: number
  promptedAt?: number
  // Prompts the person sent, typed or from the phone, since the mod loaded.
  personPrompts: number
  // The list's state (its changedAt, as text) when this mod last started a compaction, by any path: one per
  // state, cleared by a prompt of the person's.
  compactedFor?: string
  // The turn in which this mod last started a compaction: the fill read after one is stale until a turn ran.
  compactedTurn?: number
  // The turn whose closing reply stopped on the compaction, read once no hook beneath blocked its end.
  askedTurn?: number
  // The last turn's end left background work or a scheduled wake that will wake the session (Stop event).
  hasEngineWake: boolean
  // Of those, a wake the session scheduled for itself, which stands at any fill.
  hasScheduledWake: boolean
  // The turn a later look at a CI wake that has not come yet was armed in.
  recheckFor?: number
  // Silent CI watches first seen at `since`, suspected until the same silence outlasts a look.
  suspect?: { stamp: string; since: number }
  // The session the carry-over last ran for: a /clear changes the session with no session.start.
  carriedFor?: string
  // A prompt came over Remote Control, so the Claude app is connected.
  isBridgeSeen: boolean
  // The session whose open tasks the Claude app's task panel was last told of; a /clear tells it again.
  announcedFor?: string
} = {
  turn: 0,
  hasEngineWake: false,
  hasScheduledWake: false,
  isTurnRunning: false,
  toolsThisTurn: 0,
  sawTaskTool: false,
  isNudged: false,
  checkOverlap: false,
  afterCompact: false,
  isEngineCleared: false,
  isAliveStarted: false,
  isSettingsRead: false,
  nudgeAfter: 3,
  keepGoing: true,
  compactAt: compactLine(DEFAULT_COMPACT_AT_PERCENT),
  idlePrompts: 0,
  personPrompts: 0,
  isBridgeSeen: false,
}

// The engine's fs makes no missing folders, so the data folder is made through node, once per load.
export const MKDIR_SCRIPT = 'require("fs").mkdirSync(process.argv[1],{recursive:true})'
const madeDirs = new Set<string>()
async function ensureDir($: EngineInterface, dir: string): Promise<void> {
  if (madeDirs.has(dir)) return
  const { exitCode } = await $.process.run(['node', '-e', MKDIR_SCRIPT, dir], { timeoutMs: 10_000 })
  if (exitCode === 0) madeDirs.add(dir)
}

async function dataDir($: EngineInterface): Promise<string> {
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  return `${configured ?? `${home}/.claude`}/mods-data/tasks`.replaceAll('\\', '/')
}

async function mirrorOf($: EngineInterface): Promise<Mirror> {
  if (live.mirror) return live.mirror
  const session = await $.session.id()
  try {
    live.mirror = JSON.parse(String(await $.fs.read(`${await dataDir($)}/${session}.json`))) as Mirror
    live.turn = Math.max(live.turn, live.mirror.turn)
  } catch {
    live.mirror = { session, updatedAt: 0, turn: live.turn, tasks: [] }
  }
  live.mirror.root = (await $.session.root()).replaceAll('\\', '/').toLowerCase()
  return live.mirror
}

// True when the mirror file was written.
async function saveMirror($: EngineInterface, mirror: Mirror): Promise<boolean> {
  // A session writing its own list makes it current again: a resumed session's new leftovers carry over.
  delete mirror.handedOverAt
  mirror.updatedAt = await $.clock.now()
  mirror.turn = live.turn
  mirror.tasks.sort((a, b) => Number(a.id) - Number(b.id))
  if (mirror.tasks.length > KEEP_TASKS) {
    // Drop the oldest finished tasks first; open ones always stay.
    const finished = mirror.tasks.filter(task => task.status === 'completed')
    const drop = new Set(finished.slice(0, mirror.tasks.length - KEEP_TASKS).map(task => task.id))
    mirror.tasks = mirror.tasks.filter(task => !drop.has(task.id))
  }
  const dir = await dataDir($)
  await ensureDir($, dir).catch(() => undefined)
  return $.fs.write(`${dir}/${mirror.session}.json`, JSON.stringify(mirror, null, 1)).then(
    () => true,
    () => false,
  )
}

function withContext<T extends object>(result: T, note: string | undefined): T {
  if (!note || 'deny' in result) return result
  const before = (result as { context?: readonly string[] }).context ?? []
  return { ...result, context: [...before, note] }
}

// The engine's panel under the spinner draws the task files in the engine's store. The mod answers
// the task tools itself, so files there are leftovers from before it did: import what the list lacks,
// then delete them, which leaves the panel empty (it hides). Runs at a session start only.
// A subagent's task calls still go to the engine and land in this same folder (only a team gets its
// own), numbered from 1 like the mirror's, and a background subagent can outlive a turn; nothing in a
// file tells whose it is. None survives a restart, so a start imports and deletes everything. A hot
// reload deletes nothing: a subagent may be live then, and leftovers wait for the next start.
async function clearEngineStore($: EngineInterface): Promise<void> {
  if (live.isEngineCleared) return
  live.isEngineCleared = true
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const dir = `${configured ?? `${home}/.claude`}/tasks/${await $.session.id()}`.replaceAll('\\', '/')
  let names: string[]
  try {
    names = (await $.fs.list(dir)).map(entry => entry.name).filter(name => /^\d+\.json$/.test(name))
  } catch {
    return
  }
  if (names.length === 0) return
  const found = new Map<string, EngineTask>()
  for (const name of names) {
    try {
      found.set(name, JSON.parse(String(await $.fs.read(`${dir}/${name}`))) as EngineTask)
    } catch {
      // A half-written file is deleted with the rest.
    }
  }
  const mirror = await mirrorOf($)
  const now = await $.clock.now()
  if (importEngineTasks(mirror, [...found.values()], live.turn, now)) {
    mirror.changedAt = now
    // The engine's files are deleted only once the mirror holding their copy is written; until then
    // they wait for the next start.
    if (!(await saveMirror($, mirror))) return
  }
  await $.process.run(['node', '-e', UNLINK_SCRIPT, dir, ...names], { timeoutMs: 20_000 })
}

// Marks the finished list whose leftovers just reached the model, so no later session shows them again.
// Done when the note goes out, not at the start: a session that ends before its first prompt never saw
// them, and the next new session carries them instead. A list resumed and saved again after it was carried
// holds tasks this session never showed, so it stays unmarked for the next new session.
async function markHandedOver($: EngineInterface, carrier: Mirror): Promise<void> {
  if (!carrier.carriedFrom) return
  const path = `${await dataDir($)}/${carrier.carriedFrom}.json`
  const previous = JSON.parse(String(await $.fs.read(path))) as Mirror
  if (previous.updatedAt !== carrier.carriedUpdatedAt) return
  previous.handedOverAt = await $.clock.now()
  await $.fs.write(path, JSON.stringify(previous, null, 1))
}

async function carryOver($: EngineInterface): Promise<void> {
  const mirror = await mirrorOf($)
  if (mirror.tasks.length > 0 || mirror.carried) return
  const dir = await dataDir($)
  const mirrors: Mirror[] = []
  const aliveAt = new Map<string, number>()
  for (const entry of await $.fs.list(dir)) {
    try {
      const text = String(await $.fs.read(`${dir}/${entry.name}`))
      if (entry.name.endsWith('.json')) mirrors.push(JSON.parse(text) as Mirror)
      else if (entry.name.endsWith('.alive')) aliveAt.set(entry.name.slice(0, -'.alive'.length), Number(text))
    } catch {
      // A half-written or foreign file is skipped.
    }
  }
  const previous = pickPredecessor(mirrors, aliveAt, mirror.root ?? '', mirror.session, await $.clock.now())
  if (!previous) return
  const now = await $.clock.now()
  mirror.carried = openTasks(previous)
  mirror.carriedFrom = previous.session
  mirror.carriedUpdatedAt = previous.updatedAt
  mirror.changedAt = now
  await saveMirror($, mirror)
}

// The carry-over, once per session: at its start, or at the first prompt of a session a /clear began,
// by which time the session before it has marked its end.
async function carryOverOnce($: EngineInterface): Promise<void> {
  const session = await $.session.id()
  if (live.carriedFor === session) return
  live.carriedFor = session
  await carryOver($).catch(() => undefined)
}

// Writes only the stamp file, for the session id of the moment: a timer a hot reload left behind,
// or one still running after /clear, stamps the live session and never touches a task list.
async function stampAlive($: EngineInterface): Promise<void> {
  const dir = await dataDir($)
  await ensureDir($, dir).catch(() => undefined)
  await $.fs.write(`${dir}/${await $.session.id()}.alive`, String(await $.clock.now()))
}

// Stamps at once, and starts the minute timer once per load (a hot reload runs no session.start).
async function startAlive($: EngineInterface): Promise<void> {
  await stampAlive($).catch(() => undefined)
  if (live.isAliveStarted) return
  live.isAliveStarted = true
  $.clock.every(ALIVE_EVERY_MS, () => void stampAlive($).catch(() => undefined))
}

async function markEnded($: EngineInterface): Promise<void> {
  const mirror = await mirrorOf($)
  mirror.endedAt = await $.clock.now()
  if (mirror.tasks.length > 0 || mirror.carried) await saveMirror($, mirror)
}

const KEEP_GOING_DELAY_MS = 3_000

// The file another mod keeps beside this one's: `mods-data/<mod>/<name>`. Undefined when it is not there.
async function peerFile($: EngineInterface, mod: string, name: string): Promise<string | undefined> {
  const dir = (await dataDir($)).replace(/\/tasks$/, `/${mod}`)
  return $.fs.read(`${dir}/${name}`).then(String, () => undefined)
}

// While a CI wake the session waits on has not come, how often the idle session looks again.
const WAKE_RECHECK_MS = 5 * 60_000

// A hot reload leaves the old copy's timers running, and copies need not share globals: the copy that
// sees a main turn start or end writes its own name to the session's owner file, and a look acts only
// while the file names it. No file means no turn ran in this session yet, as right after a /clear.
const INSTANCE = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const ownerFile = async ($: EngineInterface) => `${await dataDir($)}/${await $.session.id()}.owner`
async function claimOwner($: EngineInterface): Promise<void> {
  await $.fs.write(await ownerFile($), INSTANCE).catch(() => undefined)
}
async function isOwner($: EngineInterface): Promise<boolean> {
  const owner = await $.fs.read(await ownerFile($)).then(String, () => '')
  return owner.trim() === INSTANCE
}

// Whether the session may compact now: the context at or past `line`, with auto-compaction on.
async function mayCompact($: EngineInterface, line: number): Promise<boolean> {
  return isPast(await compactionFill($), line) && !(await isAutoCompactOff($))
}

// Compacts the idle session, then runs `look` from the start, whatever the compaction answered: it can take
// a minute, so nothing read before it stands. `look` runs only while this copy still owns the session and no
// turn, prompt of the person's or switch of the setting came meanwhile, and is told whether it compacted.
// One compaction per state of the list: until the list changes or the person writes, later looks go
// straight to the prompt and its cap.
async function compactThenLook(
  $: EngineInterface,
  state: string,
  instructions: string,
  look: (isCompacted: boolean) => Promise<void>,
): Promise<void> {
  const [turn, personPrompts] = [live.turn, live.personPrompts]
  live.compactedFor = state
  live.compactedTurn = turn
  const isCompacted = await compactSession($, instructions)
  // A summary is a fresh start, so the prompts count from zero; a veto or a refusal changes nothing.
  if (isCompacted) live.idlePrompts = 0
  const isUnchanged = live.turn === turn && live.personPrompts === personPrompts && live.keepGoing
  if (isUnchanged && (await isOwner($).catch(() => false))) await look(isCompacted)
}

// A turn's end, looked at by the copy that owns the session while that turn is still the last: a look
// armed by an earlier turn, or by an older copy after a hot reload, does nothing. A turn whose closing reply
// stopped on the compaction compacts first, once per state of the list; then the keep-going look.
async function afterTurn($: EngineInterface, turn: number): Promise<void> {
  if (live.turn !== turn || live.isTurnRunning || !(await isOwner($).catch(() => false))) return
  const mirror = await mirrorOf($)
  if (!(await isAskedCompaction($, mirror))) return keepGoing($)
  // Read before the compaction, which lowers the fill: an ask under the line keeps every wake's hold.
  const wasPastLine = await mayCompact($, live.compactAt)
  const look = (isCompacted: boolean) => lookAfterCompaction($, isCompacted, wasPastLine)
  await compactThenLook($, String(mirror.changedAt), compactInstructions(workable(mirror)), look)
}

// Whether this turn's ask compacts the session: its closing reply stopped on the compaction, no pause holds
// the session, the list changed since the last compaction and the context is past the floor with
// auto-compaction on. The refusal stands down on the same answer, so a turn ends unrefused only when the
// compaction follows.
async function isAskedCompaction($: EngineInterface, mirror: Mirror): Promise<boolean> {
  if (live.askedTurn !== live.turn || live.compactedFor === String(mirror.changedAt)) return false
  return !(await isPauseComing($)) && (await mayCompact($, ASKED_FLOOR))
}

// After a compaction a turn asked for, or one an idle session with no task left started: the keep-going look,
// or, with no task left that needs no one and the compaction done, a prompt to carry on the step the turn
// left open, unless something else wakes the session.
async function lookAfterCompaction(
  $: EngineInterface,
  isCompacted: boolean,
  wasPastLine: boolean,
  wasWatchComing = false,
): Promise<void> {
  if (workable(await mirrorOf($)).length > 0) return keepGoing($, wasPastLine)
  if (!isCompacted || live.isTurnRunning || live.hasEngineWake || wasWatchComing) return
  if ((await isPauseComing($)) || (await isWatchComing($))) return
  await $.prompt.submit({ text: compactedText() })
}

// A turn that ended with work nobody has to wait for gets a prompt to carry on, unless something else
// wakes the session (background work, a scheduled wake, a CI watch, a plan-limit pause) or the last prompts
// changed nothing on the list. A CI wake still coming is looked at again while the session stays idle, so
// one that never arrives cannot hold the prompt back for good; a pause is usage-guard's to end. Past the
// compaction line the session compacts first, and background work or a CI watch no longer holds the prompt
// back, since a task that waits on one is put on hold; `wasPastLine` carries that reading from before a
// compaction this end ran, which lowers the fill. With no task left it compacts past the line too.
async function keepGoing($: EngineInterface, wasPastLine = false): Promise<void> {
  if (live.isTurnRunning) return
  const mirror = await mirrorOf($)
  const tasks = workable(mirror)
  if (live.hasScheduledWake || (await isPauseComing($))) return
  if (tasks.length === 0) return compactIdleNearLimit($, String(mirror.changedAt))
  const state = String(mirror.changedAt)
  const isDue = wasPastLine || (await mayCompact($, live.compactAt))
  if (isDue && live.compactedFor !== state)
    return compactThenLook($, state, compactInstructions(tasks), () => keepGoing($, true))
  if (!isDue && live.hasEngineWake) return
  if (!isDue && (await isWatchComing($))) return recheckLater($)
  const isIdle = live.idlePrompts > 0 && live.promptedAt === mirror.changedAt
  if (isIdle && live.idlePrompts >= MAX_IDLE_PROMPTS) return
  live.idlePrompts = isIdle ? live.idlePrompts + 1 : 1
  live.promptedAt = mirror.changedAt
  await $.prompt.submit({ text: keepGoingText(tasks) })
}

// A turn that ended near the compaction point with no task left that needs no one. The idle gap is where a
// compaction cuts off no work, so it runs even while a CI watch or background work will wake the session:
// that wake's turn would otherwise start with the context nearly full. The prompt to carry on follows only
// when nothing else wakes the session, since turns were seen stopping there only because the context was
// full, in words no phrase check knows. Once until the list changes or the person writes: a context still
// past the line after a compaction, or a veto, then waits for them instead of looping. Never in the turn of
// another compaction, whose look may land here when the last task went on hold meanwhile.
async function compactIdleNearLimit($: EngineInterface, state: string): Promise<void> {
  if (live.compactedTurn === live.turn || live.compactedFor === state) return
  if (!(await mayCompact($, live.compactAt))) return
  // Read before the compaction: a CI wake sent while it runs reads as settled afterwards, yet still came.
  const wasWatchComing = await isWatchComing($)
  const look = (isCompacted: boolean) => lookAfterCompaction($, isCompacted, true, wasWatchComing)
  await compactThenLook($, state, compactInstructions([]), look)
}

// One look per turn; a turn that starts meanwhile, turning keepGoing off, or a newer copy cancels it.
function recheckLater($: EngineInterface): void {
  const turn = live.turn
  if (live.recheckFor === turn) return
  live.recheckFor = turn
  $.clock.after(WAKE_RECHECK_MS, async () => {
    if (live.turn !== turn || !live.keepGoing || !(await isOwner($).catch(() => false))) return
    live.recheckFor = undefined
    await keepGoing($).catch(() => undefined)
  })
}

// A CI watch that wakes the session by itself. One that reads silent is only suspected at first, since the
// computer may have slept or the session just resumed before ci-watch could poll again; it counts as gone
// once the same silence outlasts a look and two poll intervals.
async function isWatchComing($: EngineInterface): Promise<boolean> {
  const state = await ciWatchState(name => peerFile($, 'ci-watch', name), await $.session.id())
  const now = await $.clock.now()
  const isComing = hasPendingWake(state, now)
  const silent = isComing ? undefined : silentWatches(state, now)
  if (silent === undefined) {
    live.suspect = undefined
    return isComing
  }
  if (live.suspect?.stamp !== silent.stamp) live.suspect = { stamp: silent.stamp, since: now }
  return now - live.suspect.since < Math.max(WAKE_RECHECK_MS, 2 * silent.pollMs)
}

// A plan-limit pause that wakes the session by itself, or whose automatic resume the person cancelled.
async function isPauseComing($: EngineInterface): Promise<boolean> {
  return isPauseHolding(await peerFile($, 'usage-guard', 'pause.json'), await $.clock.now())
}

// The reason to refuse a turn's end while a task needs no one and nothing will wake the session, so the
// turn goes on instead of ending on a step it announced. Once per stop: the engine marks the next one
// `stop_hook_active`, which always ends, and the keep-going prompt takes over from there. A turn whose
// closing reply stopped on the compaction, or one past the compaction line, ends unrefused: the compaction
// and the prompt after it follow between turns, where no turn's work is cut off.
async function refusedStop($: EngineInterface, isRepeat: boolean): Promise<string | undefined> {
  if (!live.keepGoing || isRepeat || live.hasScheduledWake) return undefined
  const mirror = await mirrorOf($)
  if (await isAskedCompaction($, mirror)) return undefined
  const tasks = workable(mirror)
  if (tasks.length === 0 || (await isPauseComing($)) || (await mayCompact($, live.compactAt))) return undefined
  if (live.hasEngineWake || (await isWatchComing($))) return undefined
  return keepGoingText(tasks)
}

// Publishes the line from which a turn's end may compact the session, while keep-going, the line and
// auto-compaction are on, or null. The setting only, not each turn's decision, which also weighs the list,
// the wakes coming and the last compaction. Run from this copy's own events only (the session's start, each
// turn's start and end), never from a timer, which a hot reload leaves running in the copy it replaced. A copy
// that has not read the settings file yet (after a hot reload) reads it once first.
async function publishLine($: EngineInterface): Promise<void> {
  if (!live.isSettingsRead) await readSettings($).catch(() => undefined)
  const isOn = live.keepGoing && Number.isFinite(live.compactAt) && !(await isAutoCompactOff($))
  await publishCompactLine($, isOn ? live.compactAt : null)
}

// The settings file at the session's start, before any tool call: the settings module follows it from
// there. Read here, since an engine handle is never passed into another file.
async function readSettings($: EngineInterface): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const config = (givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))) ?? `${home}/.claude`
  const file = await $.fs.read(`${config}/mods-data/tasks/settings.json`.replace(/\\/g, '/')).catch(() => '')
  const manifest = (dir: string) => $.fs.read(`${$.plugin.root}${dir}/plugin.json`)
  applyFile(String(file), String(await manifest('/.claude-plugin').catch(() => manifest('').catch(() => ''))))
  live.isSettingsRead = true
}

type On = Parameters<Register>[0]

// Registers the task command and the session's start and end.
function registerLifecycle(on: On): void {
  // `/task-list [help | settings]`; with no argument, the task list. Any other argument gets the help.
  // Not `/tasks`: that name is a built-in command, and the engine refuses it.
  on('command.run', { command: COMMAND }, async ($, e) => {
    // Typed with no word over Remote Control (the phone, the web, Desktop viewing a CLI session), where no
    // row draws: the bare command answers with the phone text.
    const verb = e.args.trim() || (e.origin?.kind === 'bridge' ? 'phone' : '')
    if (verb === 'phone') return { text: `${phoneText((await mirrorOf($)).tasks)}\n/task-list help for more` }
    if (verb !== '' && verb !== 'settings') return { text: HELP }
    const [id, title] = verb === '' ? [PANE, 'Tasks'] : [SETTINGS_PANE, 'Tasks settings']
    await $.ui.open({ id, title, focus: true })
    return { text: verb === '' ? 'Opened the task list.' : 'Opened the tasks settings.' }
  })

  on('session.start', async ($, e, next) => {
    // A settings file that cannot be read never costs the start: the loaded options stand.
    await readSettings($).catch(() => undefined)
    const result = await next(e)
    // A refused command must never cost the rest of the start: the list, the carry-over, the band.
    await $.command
      .register({ name: COMMAND, description: 'The task list', argumentHint: HINT })
      .catch(() => undefined)
    const dir = await dataDir($)
    // Done before this session's list is read, so the two never race.
    const days = [String(SWEEP_DAYS), String(DONE_SWEEP_DAYS)]
    const sweep = ['node', `${$.plugin.root}/${SWEEP_SCRIPT}`, dir, await $.session.id(), ...days]
    await $.process.run(sweep, { timeoutMs: 20_000 }).catch(() => undefined)
    await clearEngineStore($).catch(() => undefined)
    await carryOverOnce($)
    await startAlive($)
    await publishLine($).catch(() => undefined)
    await registerOwnTools($, HOLD_HELP).catch(() => false)
    return result
  })

  // After a /clear the process goes on under a new session id with no session.start: the next save
  // reads that session's own mirror.
  on('session.end', async ($, e, next) => {
    await markEnded($).catch(() => undefined)
    // Turned off or uninstalled mid-session: the ctx row stops marking a line nothing acts on any more.
    if (e.reason === 'unload') await publishCompactLine($, null).catch(() => undefined)
    live.mirror = undefined
    resetReview()
    return next(e)
  })
}

// Registers the turn events and the compaction event.
function registerTurns(on: On): void {
  on('turn.start', async ($, e, next) => {
    await startAlive($)
    // A subagent's turn (2.1.299+) runs inside or after main's: it starts no new main turn.
    if ((e as { agentId?: string }).agentId !== undefined) return next(e)
    live.turn += 1
    // A turn this copy sees silences any look an older copy left armed.
    await claimOwner($)
    await publishLine($).catch(() => undefined)
    live.isTurnRunning = true
    live.toolsThisTurn = 0
    live.sawTaskTool = false
    live.isNudged = false
    live.checkOverlap = false
    return next(e)
  })

  // The main session's turn end, with what the engine still has in flight to wake it. Read before the
  // keep-going look, which waits a moment after the turn completes. A closing reply that stops on the
  // compaction is read here, once nothing beneath blocked the end, before a refusal could make another
  // reply the last.
  on('classic.Stop', async ($, e, next) => {
    live.hasEngineWake = hasEngineWake(e)
    live.hasScheduledWake = hasScheduledWake(e)
    await publishLine($).catch(() => undefined)
    const result = await next(e)
    // A refusal or a stop a handler beneath already gave stands as it is.
    if (result.block !== undefined || result.preventContinuation) return result
    const reply = (e as { last_assistant_message?: string }).last_assistant_message ?? ''
    // The latest reply decides, whatever an earlier stop of this turn read.
    live.askedTurn = live.keepGoing && mentionsCompaction(reply) ? live.turn : undefined
    const reason = await refusedStop($, e.stop_hook_active).catch(() => undefined)
    return reason ? { ...result, block: reason } : result
  })

  on('turn.complete', async ($, e, next) => {
    // A subagent's turn ends inside main's or after it: main's turn is not over.
    if (e.agentId !== undefined) return next(e)
    live.isTurnRunning = false
    await claimOwner($)
    // Looked at a moment after the turn ends, never from the end itself: a prompt sent there was seen lost.
    // `reason` is the engine's TurnCompleteReason ('answer' | 'aborted' | 'refusal' | 'error'): only a turn
    // the model answered goes on.
    if (live.keepGoing && e.reason === 'answer') {
      live.askedTurn = mentionsCompaction(e.answer) ? live.turn : undefined
      const turn = live.turn
      $.clock.after(KEEP_GOING_DELAY_MS, () => void afterTurn($, turn).catch(() => undefined))
    }
    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    live.afterCompact = true
    return result
  })
}

// Registers the prompt hooks: the carry-over and stale notes, and the open-list reminder.
function registerPrompts(on: On): void {
  on('prompt.submit', async ($, e, next) => {
    // The person's own prompt, typed or from the phone: the keep-going count starts over.
    if (e.origin?.kind === 'composer' || e.origin?.kind === 'bridge') {
      live.idlePrompts = 0
      live.personPrompts += 1
      live.compactedFor = undefined
      if (e.origin?.kind === 'bridge') live.isBridgeSeen = true
    }
    if (live.isTurnRunning) return next(e)
    await carryOverOnce($)
    const mirror = await mirrorOf($)
    const notes: string[] = []
    if (!mirror.isCarryNoted && mirror.carried?.length) {
      notes.push(carriedText(mirror.carried))
      mirror.isCarryNoted = true
      await saveMirror($, mirror)
      await markHandedOver($, mirror).catch(() => undefined)
    }
    const note = live.afterCompact ? openListText(mirror, live.turn) : staleText(mirror, live.turn)
    live.afterCompact = false
    if (note) notes.push(note)
    if (live.isBridgeSeen && live.announcedFor !== live.carriedFor && (await hasBuiltInCreate($))) {
      live.announcedFor = live.carriedFor
      const announce = announceText(mirror)
      if (announce) notes.push(announce)
    }
    if (notes.length === 0) return next(e)
    return next({ ...e, context: [...(e.context ?? []), ...notes] })
  })

  on('prompt.attachment', { type: 'task_reminder' }, async ($, e, next) => {
    const answer = await next(e)
    if (e.agentId) return answer
    return { text: openListText(await mirrorOf($), live.turn) }
  })
}

// Answers a main-session task call (`tool` is the built-in name it stands for) from the mirror. A built-in
// name's record goes through that tool's own mapper; a stand-in has none, so it sends the record as text.
async function answerTaskCall($: EngineInterface, tool: string, args: TaskArgs, isStandIn: boolean) {
  live.sawTaskTool = true
  const mirror = await mirrorOf($)
  const now = await $.clock.now()
  const before = JSON.stringify(mirror)
  const output = answerTool(mirror, tool, args, live.turn, now)
  if (tool === 'TaskUpdate' && args.status === 'in_progress' && (output as { success: boolean }).success) {
    live.checkOverlap = true
  }
  if (JSON.stringify(mirror) !== before) {
    mirror.changedAt = now
    noteListChanged()
    await saveMirror($, mirror)
  }
  const refusal = tool === 'TaskCreate' ? (output as { error?: string }).error : undefined
  return refusal ? { deny: refusal } : { result: isStandIn ? JSON.stringify(output) : output }
}

// The command a shell call runs, or '' for any other tool.
function shellCommand(e: { tool: string }): string {
  return e.tool === 'Bash' || e.tool === 'PowerShell' ? String((e as { command?: unknown }).command) : ''
}

// Why a main-session commit waits, if it does. It waits only where a task tool can release it, since
// without one it would wait for good.
async function commitHold($: EngineInterface, isAmending: boolean): Promise<string | undefined> {
  return (await hasListTool($)) ? commitRefusal(await mirrorOf($), await $.clock.now(), isAmending) : undefined
}

// Whether a shell call commits: 'amend' when every commit in it amends the last one, 'new' otherwise.
function commitKind(e: { tool: string }): 'new' | 'amend' | undefined {
  const command = shellCommand(e)
  const isPowerShell = e.tool === 'PowerShell'
  if (!isCommit(command, isPowerShell)) return undefined
  return isAmend(command, isPowerShell) ? 'amend' : 'new'
}

// The kind of commit the project's gate covers. A commit in another repo records nothing for the project,
// so it is undefined there, as it is for a call that commits nothing.
async function projectCommitKind($: EngineInterface, e: { tool: string }): Promise<'new' | 'amend' | undefined> {
  const kind = commitKind(e)
  if (kind === undefined) return undefined
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  const folder = commitFolder(shellCommand(e), isWindows, e.tool === 'PowerShell')
  if (folder === null) return kind
  return (await isOutsideProject($, folder, isWindows)) ? undefined : kind
}

// Whether HEAD in the session's folder can show what a commit call did: the call is asked to run in the
// foreground and is only plain git steps.
function isHeadTelling(e: { tool: string }): boolean {
  if ((e as { run_in_background?: unknown }).run_in_background === true) return false
  return isPlainGitSequence(shellCommand(e), e.tool === 'PowerShell')
}

// The trimmed stdout of a git read run in the session's folder, or undefined where git fails or the read does.
async function gitOut($: EngineInterface, args: string[]): Promise<string | undefined> {
  try {
    const read = await $.process.run(['git', ...args], { cwd: await $.session.cwd(), timeoutMs: 10_000 })
    return read.exitCode === 0 ? read.stdout.trim() : undefined
  } catch {
    return undefined
  }
}

// The commit HEAD names in the folder the session's shell is in, or undefined where git names none (no
// repo, no commit yet, no git) or the read fails.
function headCommit($: EngineInterface): Promise<string | undefined> {
  return gitOut($, ['rev-parse', '--verify', '--quiet', 'HEAD'])
}

// One absolute path; a git older than 2.31 prints the option back and a relative path, and exits 0.
const ABSOLUTE_PATH = /^(?:[a-zA-Z]:)?[/\\][^\n]*$/

// Whether a commit in this folder lands in another repo than the project's: a linked worktree shares its
// repo's common dir, a failed read keeps the commit under the gate, and Windows paths match in any case.
async function isOutsideProject($: EngineInterface, folder: string | undefined, isWindows: boolean) {
  const commonDir = async (dir: string) => {
    const read = await gitOut($, ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
    return read !== undefined && ABSOLUTE_PATH.test(read) ? read : undefined
  }
  const commit = await commonDir(folder ?? (await $.session.cwd()))
  const project = await commonDir(await $.session.root())
  if (commit === undefined || project === undefined) return false
  const key = (path: string) => (isWindows ? path.replaceAll('\\', '/').toLowerCase() : path)
  return key(commit) !== key(project)
}

// Whether the shell call's answer is its end, not a run the engine moved to the background.
function hasFinished(answered: { result?: unknown }): boolean {
  const record = answered.result
  if (typeof record !== 'object' || record === null) return true
  return typeof (record as { backgroundTaskId?: unknown }).backgroundTaskId !== 'string'
}

// Whether a commit call nothing refused landed. A shell call's exit code is its last command's, so a HEAD
// read before it (`headBefore`) answers instead once the call has finished: the commit failed only when
// HEAD stayed put. Without both, a clean exit counts, so a commit the mod cannot see still waits for the
// next list change.
async function hasCommitLanded(
  $: EngineInterface,
  answered: { result?: unknown; isError?: boolean },
  headBefore?: string,
): Promise<boolean> {
  if (headBefore === undefined || !hasFinished(answered)) return !answered.isError
  return (await headCommit($)) !== headBefore
}

// Registers the task tools' answers, the tool-call checks and the hold description.
function registerTools(on: On): void {
  on('tool.call', async ($, e, next) => {
    // The stand-ins' `taskmod_` names are this mod's alone; any other tool passes through as it is.
    const tool = builtInName(e.tool)
    // The own tools serve the main session's list only; a subagent's calls, task calls included, run on
    // the engine's own tools, so its list stays out of this session's.
    if (e.agentId) {
      return tool !== e.tool ? ({ deny: 'This task list belongs to the main session.' } as never) : next(e)
    }
    if (TASK_TOOLS.has(tool)) {
      return (await answerTaskCall($, tool, e as unknown as TaskArgs, tool !== e.tool)) as never
    }
    const commit = await projectCommitKind($, e)
    const refusal = commit ? await commitHold($, commit === 'amend') : undefined
    if (refusal) return { deny: refusal } as never
    const headBefore = commit === 'new' && isHeadTelling(e) ? await headCommit($) : undefined
    const answered = await next(e)
    if (commit === 'new' && !('deny' in answered) && (await hasCommitLanded($, answered, headBefore))) {
      noteCommitted()
    }
    const isDone = !('deny' in answered) && !(answered as { isError?: boolean }).isError
    const result = isDone && EDIT_TOOLS.has(e.tool) ? withContext(answered, editNote(await mirrorOf($))) : answered
    if (UNCOUNTED_TOOLS.has(e.tool)) return result
    if (live.checkOverlap) {
      live.checkOverlap = false
      const overlap = overlapText(await mirrorOf($))
      if (overlap) return withContext(result, overlap)
    }
    live.toolsThisTurn += 1
    if (live.nudgeAfter <= 0 || live.isNudged || live.sawTaskTool || live.toolsThisTurn < live.nudgeAfter)
      return result
    if (openTasks(await mirrorOf($)).length > 0) return result
    live.isNudged = true
    return withContext(result, nudgeText(live.toolsThisTurn))
  })

  // The task tool itself knows no hold state; its description teaches the convention.
  on('tool.describe', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const described = await next(e)
    return { ...described, description: `${described.description}\n\n${HOLD_HELP}` }
  })
}

export const register: Register = (on, options) => {
  // The settings come from the mod's own file over the loaded options, read again as it changes.
  settings(on, options, values => {
    live.nudgeAfter = Number(values.nudgeAfterTools ?? 3)
    live.keepGoing = values.keepGoing !== false
    live.compactAt = compactLine(values.compactAtPercent)
  })

  registerLifecycle(on)
  registerTurns(on)
  registerPrompts(on)
  registerTools(on)
}
