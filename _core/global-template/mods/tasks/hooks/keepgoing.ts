import type { Mirror, MirrorTask } from './mirror'

// Keep going: a turn that ends while a task on the list needs no one gets a prompt to carry on, so an
// unattended run never sits idle with work left that nobody has to wait for. Pure, no engine access:
// register.ts decides when to look and sends the prompt.

/** Prompts in a row, with no change to the task list between them, before the mod stops asking. */
export const MAX_IDLE_PROMPTS = 2

/** How long a CI watch may go without a poll and still count as a wake, at the least: three poll intervals
 * when ci-watch polls slower than every 200 s. */
export const WATCH_SILENCE_MS = 10 * 60_000

/** How long a watch saved before ci-watch stamped its polls counts as a wake: ci-watch gives up after an hour. */
export const WATCH_LIMIT_MS = 65 * 60_000

/** The `compactAtPercent` setting's default: the context every session loads at start already fills much of
 * the window, so a lower line compacts too often; past 90% of the auto-compaction point, the turn that
 * crosses it still has a tenth of that point before Claude Code's own compaction. */
export const DEFAULT_COMPACT_AT_PERCENT = 90

/**
 * The `compactAtPercent` setting as a share of the auto-compaction point: the line from which a turn's end
 * compacts the session and goes on. 0, a negative or a value that is no number turns the line off.
 */
export function compactLine(percent: unknown): number {
  const value = Number(percent ?? DEFAULT_COMPACT_AT_PERCENT)
  return Number.isFinite(value) && value > 0 ? value / 100 : Number.POSITIVE_INFINITY
}

/** Context fill from which a compaction a turn asked for, by a closing reply that stops on the
 * compaction, goes ahead: under it a compaction gains little, and a mention is more likely talk about one. */
export const ASKED_FLOOR = 0.5

/** Whether the context fill, a share of the auto-compaction point, is past `line`. False when unknown. */
export function isPast(fill: number | undefined, line: number): boolean {
  return fill !== undefined && fill >= line
}

// How a reply stops on the compaction: work put off until after it, a stop before it, the session near
// it, the context full. Each form fills a whole clause: it starts where the sentence or a clause starts
// (after a comma, semicolon, colon, dash, or "so", "and", "but", "then") with the speaker or the context as
// its subject, and ends where the clause ends. So most reports of what happens around a compaction, plans
// about compaction code, and clauses that go on past the compaction ("the context is almost full of
// fixtures") say none of these. Work put off counts only with a verb that resumes it, or that stops here
// and now, with no "which" or "who" clause in between. A phrase check still misreads some sentences: a
// misread costs one compaction, past ASKED_FLOOR only, once while the task list stays the same.
const JOIN = String.raw`[,;:]\s+|\s+[-—–]\s+|,?\s+(so|and|but|then)\s+`
const LEAD = String.raw`(^|${JOIN})((so|and|but|then|now|ok|okay)\b,?\s+)?`
const RELATIVE = String.raw`(which|who|whom|whose|that|where|when)\b`
const CLAUSE_END = String.raw`\s*($|[.!?;:)]|,(?!\s*${RELATIVE})|\s+(so|and|but|then)\b|\s+[-—–]\s)`
const COMPACTION = String.raw`(the\s+|a\s+|this\s+)?(auto-?)?compaction`
const GAP = String.raw`((?!\b(which|who|whom|whose)\b)[^.!?]){0,60}`
const SUBJECT = String.raw`(I'll|I will|I'm going to|I am going to|we'll|we will|we're going to|let me|let's)\s+`
const RESUME = String.raw`(continue|carry on|resume|keep going|proceed|go on|finish|` +
  String.raw`pick\s+(\w+\s+)?(back\s+)?up|get back to|come back to)\b` + GAP
const HALT = String.raw`(stop|pause|wait)(\s+(here|now|for now|there|working))*\s+`
const FUTURE = SUBJECT + `(${RESUME}|${HALT})`
const WHEN = String.raw`\b(after|once|when|until)\s+(after\s+)?`
const SPEAKER = String.raw`(we're|we are|I'm|I am|it's|the session is|this session is)\s+`
const STOPS_ON_COMPACTION = new RegExp(
  LEAD +
    '(' +
    [
      FUTURE + WHEN + COMPACTION,
      FUTURE + WHEN + String.raw`(it|the session|this session|the context)\s+compacts`,
      String.raw`((I'm|I am|we're|we are)\s+)?(stopping|pausing|wrapping up|ending (the|this) turn)\b` + GAP +
        String.raw`\b(before|until|ahead of)\s+` + COMPACTION,
      `(${SPEAKER})?` + String.raw`(near|nearing|close to|approaching)\s+` + COMPACTION + String.raw`(\s+point)?`,
      String.raw`((the|my|our|this)\s+)?(context|context window)\s+is\s+(now\s+)?(almost|nearly)\s+full`,
      String.raw`((I'm|I am|we're|we are)\s+)?running\s+(low on|out of)\s+context`,
    ].join('|') +
    ')' +
    String.raw`(\s+now)?` +
    CLAUSE_END,
  'i',
)

// Markdown a reply wraps a line in: heading, quote and list marks before it, emphasis marks in it (an
// underscore only at a word's edge, so names like compact_and_continue keep theirs).
const LINE_MARKS = /^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)*/
const INLINE_MARKS = /\*\*|__|\*|(?<!\w)_|_(?!\w)/g
const FENCE = /^\s*(```|~~~)/
const CODE_SPAN = /(`+)[^`]*?\1/g

// The reply's lines outside fenced code blocks; a fence left open hides every line after it.
function proseLines(reply: string): string[] {
  let isCode = false
  const lines: string[] = []
  for (const line of reply.split('\n')) {
    if (FENCE.test(line)) isCode = !isCode
    else if (!isCode) lines.push(line)
  }
  return lines
}

// The reply's last two sentences, read as plain text without its code, leaving out the State line a
// reply may close with. Every line ends a sentence, so a stop after a list, a heading or a label stands
// on its own, and a phrase in a code block or code span never reads as the reply's own words.
function closingSentences(reply: string): string[] {
  return proseLines(reply)
    .map(line => line.replace(CODE_SPAN, '').replace(LINE_MARKS, '').replace(INLINE_MARKS, ''))
    .filter(line => !/^\s*State:/.test(line))
    .flatMap(line => line.split(/(?<=[.!?]["')\]]*)\s+/))
    .map(sentence => sentence.trim())
    .filter(Boolean)
    .slice(-2)
}

/** Whether a turn's final reply closes by stopping on the coming compaction. */
export function mentionsCompaction(reply: string): boolean {
  return closingSentences(reply).some(sentence => STOPS_ON_COMPACTION.test(sentence))
}

/** The tasks the model can work on now: open, not on hold, not waiting on another open task. */
export function workable(mirror: Mirror): MirrorTask[] {
  const isOpen = (task: MirrorTask) => task.status !== 'completed' && !task.droppedAt
  const openIds = new Set(mirror.tasks.filter(isOpen).map(task => task.id))
  const ready = mirror.tasks.filter(
    task => isOpen(task) && !task.hold && !(task.blockedBy ?? []).some(id => openIds.has(id)),
  )
  // The one in progress first: it is the work the turn stopped in.
  const isStarted = (task: MirrorTask) => task.status === 'in_progress'
  return [...ready.filter(isStarted), ...ready.filter(task => !isStarted(task))]
}

type WatchFields = {
  outcome?: string
  wakePending?: boolean
  settledAt?: number
  pushedAt?: number
  startedAt?: number
  polledAt?: number
  pollMs?: number
}

/**
 * ci-watch's state file of session `id` with its run watches' own file (`<id>.runs.json`) laid in, as one
 * text for `hasPendingWake` and `silentWatches`. `read` gives a file of ci-watch's folder by name, undefined
 * when it is not there. A run watches file that does not parse leaves the state as it is.
 */
export async function ciWatchState(
  read: (name: string) => Promise<string | undefined>,
  id: string,
): Promise<string | undefined> {
  return withRunWatches(await read(`${id}.json`), await read(`${id}.runs.json`))
}

function withRunWatches(ciWatchState: string | undefined, runWatches: string | undefined): string | undefined {
  if (!runWatches) return ciWatchState
  try {
    const runs = (JSON.parse(runWatches) as { workflowRuns?: unknown }).workflowRuns
    return JSON.stringify({ ...(JSON.parse(ciWatchState || '{}') as object), workflowRuns: runs })
  } catch {
    return ciWatchState
  }
}

// Every watch in ci-watch's state file: its PR watches and its workflow-run watches, which carry the same fields.
function watchesOf(ciWatchState: string): WatchFields[] {
  const state = JSON.parse(ciWatchState) as { watches?: WatchFields[]; workflowRuns?: WatchFields[] }
  return [...(state.watches ?? []), ...(state.workflowRuns ?? [])]
}

// A watch ci-watch is still polling. One whose poller stopped (a reload that left no timer, a retired
// instance) never wakes the session, so it must not hold the keep-going prompt back.
const isPolled = (watch: WatchFields, now: number) =>
  watch.polledAt !== undefined
    ? now - watch.polledAt <= Math.max(WATCH_SILENCE_MS, 3 * (watch.pollMs ?? 0))
    : watch.startedAt === undefined || now - watch.startedAt <= WATCH_LIMIT_MS

/**
 * How long a push to a settled watch's PR counts as pending. Right after a push GitHub can still name the old
 * head, so ci-watch only stamps the settled watch and restarts it on the new head at its next poll (under a
 * minute). A push that moved no commit never restarts it: past this, it is no wake.
 */
export const PUSH_RESTART_MS = 5 * 60_000

const isPushedSinceSettled = (watch: WatchFields, now: number) =>
  watch.pushedAt !== undefined &&
  watch.settledAt !== undefined &&
  watch.pushedAt > watch.settledAt &&
  now - watch.pushedAt <= PUSH_RESTART_MS

/**
 * What is still coming that wakes the session on its own: a CI watch not yet settled or not yet sent while
 * ci-watch still polls it, or one pushed to again a moment ago.
 */
export function hasPendingWake(ciWatchState: string | undefined, now = 0): boolean {
  if (!ciWatchState) return false
  try {
    const watches = watchesOf(ciWatchState)
    const isWaiting = (watch: WatchFields) => (!watch.outcome || watch.wakePending) && isPolled(watch, now)
    return (watches ?? []).some(watch => isWaiting(watch) || isPushedSinceSettled(watch, now))
  } catch {
    return false
  }
}

/**
 * The watches still waiting that read as unpolled, as one stamp that changes whenever any of them is polled
 * again, with the slowest poll interval among them. Undefined when there is none.
 */
export function silentWatches(
  ciWatchState: string | undefined,
  now = 0,
): { stamp: string; pollMs: number } | undefined {
  if (!ciWatchState) return undefined
  try {
    const watches = watchesOf(ciWatchState)
    const silent = watches.filter(watch => (!watch.outcome || watch.wakePending) && !isPolled(watch, now))
    if (silent.length === 0) return undefined
    const stamp = silent.map(watch => `${watch.polledAt ?? 'none'}@${watch.startedAt ?? 'none'}`).join(',')
    return { stamp, pollMs: Math.max(...silent.map(watch => watch.pollMs ?? 0)) }
  } catch {
    return undefined
  }
}

/**
 * What the engine's Stop event says will wake the session on its own: background work still in flight (a
 * shell job run in the background, a subagent, a monitor) or a scheduled wake (`/loop`, a cron, a wakeup).
 */
export function hasEngineWake(stop: { background_tasks?: unknown[]; session_crons?: unknown[] }): boolean {
  return (stop.background_tasks?.length ?? 0) > 0 || hasScheduledWake(stop)
}

/** A wake the session scheduled for itself (`/loop`, a cron, a wakeup): a pace it chose, so it always stands. */
export function hasScheduledWake(stop: { session_crons?: unknown[] }): boolean {
  return (stop.session_crons?.length ?? 0) > 0
}

/**
 * A plan-limit pause that still holds the session until its wake: active (usage-guard wakes it), or
 * cancelled (the person declined any automatic resume before the reset). A pause whose wake passed while no
 * session was open stays "active" on disk until one starts; past its wake, neither holds anything back.
 */
export function isPauseHolding(pauseFile: string | undefined, now: number): boolean {
  if (!pauseFile) return false
  try {
    const pause = JSON.parse(pauseFile) as { status?: string; wakeAt?: number }
    const isHeld = pause.status === 'active' || pause.status === 'cancelled'
    return isHeld && typeof pause.wakeAt === 'number' && pause.wakeAt > now
  } catch {
    return false
  }
}

export function keepGoingText(tasks: readonly MirrorTask[]): string {
  const [first, ...rest] = tasks
  const more = rest.length > 0 ? ` (and ${rest.length} more with no hold)` : ''
  return (
    `[tasks] The turn ended, and task #${first?.id} ` +
    `"${first?.subject}"${more} needs no one. Continue it now. If it waits on a person, a decision or ` +
    'another task, put it on hold with what it waits on; if it is done, mark it completed.'
  )
}

/**
 * What the summary of a compaction this mod starts must carry, so the work goes on: the first workable task
 * or, with none, the step the last turn left open.
 */
export function compactInstructions(tasks: readonly MirrorTask[]): string {
  const [first] = tasks
  const work = first
    ? `task #${first.id} "${first.subject}" with its next step`
    : 'the step the last turn left open'
  return (
    `The session compacts so the work goes on in a fresh context. Keep ${work}, what was tried and ruled ` +
    'out, open PRs and branches, and every promise owed to the person.'
  )
}

/** The prompt after a compaction this mod started, when no task on the list needs no one. */
export function compactedText(): string {
  return (
    '[tasks] The session compacted, so a full context is no reason to stop. Carry on the ' +
    'step the last turn left open now. If what is left waits on a person, say so in one line and end the turn.'
  )
}
