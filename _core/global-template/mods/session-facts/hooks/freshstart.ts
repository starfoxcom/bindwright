// When to suggest a fresh session: a session that has compacted many times works on a summary of
// summaries, and one whose transcript has grown large is slow to open, since the whole file is read
// then. The suggestion is a card for the person, once per level crossed, at a break in the work.

/**
 * Compaction counts that each earn one card. Each summary is built partly from the one before, and
 * what a summary drops grows with every round, so the levels double from the tenth.
 */
export const COMPACTION_LEVELS = [10, 20, 40, 80, 160]

/**
 * Transcript sizes in MB that each earn one card. Opening a session reads the whole file: at 250 MB that
 * takes over a second and half a gigabyte of memory, at 1 GB several seconds and close to 2 GB.
 */
export const SIZE_LEVELS_MB = [250, 500, 1000, 2000]

/** The host-side reader of the transcript's size and compactions, from the plugin root. */
export const GROWTH_SCRIPT = 'scripts/growth.cjs'

const MB = 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000

/** How far the transcript has been read: its size, the compactions counted, when it began. */
export type Growth = { bytes: number; offset: number; compactions: number; firstAt?: number }

/** The highest level of each kind a card has already been shown for. */
export type Shown = { compactions: number; sizeMb: number }

/** What the mod keeps per session between readings. */
export type FreshStart = { growth: Growth; shown: Shown }

export const NOTHING_SHOWN: Shown = { compactions: 0, sizeMb: 0 }

/** The highest level `value` has reached; 0 below the first. */
export function levelOf(value: number, levels: number[]): number {
  return levels.filter(level => value >= level).pop() ?? 0
}

/** The levels a new card would mark as shown, or undefined when neither kind passed a new level. */
export function dueLevels(growth: Growth, shown: Shown): Shown | undefined {
  const compactions = levelOf(growth.compactions, COMPACTION_LEVELS)
  const sizeMb = levelOf(growth.bytes / MB, SIZE_LEVELS_MB)
  if (compactions <= shown.compactions && sizeMb <= shown.sizeMb) return undefined
  return { compactions: Math.max(compactions, shown.compactions), sizeMb: Math.max(sizeMb, shown.sizeMb) }
}

function parsed(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

type TaskRow = { status?: unknown; hold?: unknown; droppedAt?: unknown; doneAt?: unknown }

/**
 * Whether the work is at a break: no PR of the session in flight in ci-watch's watch list and no workflow
 * run in its run watches file, and no task in progress in the tasks mod's list (by that mod's rule: neither
 * on hold nor deleted), or one finished since `turnStartedAt`, the start of the turn now ending. A mod that
 * is not installed leaves no file, which counts as nothing in flight.
 */
export function isBreak(
  ciWatchText: string,
  runWatchesText: string,
  tasksText: string,
  turnStartedAt?: number,
): boolean {
  const isWatching = (list: unknown) => Array.isArray(list) && list.length > 0
  if (isWatching(parsed(ciWatchText)?.watches) || isWatching(parsed(runWatchesText)?.workflowRuns)) return false
  const list = parsed(tasksText)
  const tasks = Array.isArray(list?.tasks) ? (list.tasks as TaskRow[]) : []
  if (!tasks.some(task => task.status === 'in_progress' && !task.hold && !task.droppedAt)) return true
  if (turnStartedAt === undefined) return false
  return tasks.some(task => task.status === 'completed' && isCount(task.doneAt) && task.doneAt >= turnStartedAt)
}

function sizeText(bytes: number): string {
  const mb = bytes / MB
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
}

function daysOf(growth: Growth, now: number): number {
  return growth.firstAt === undefined ? 0 : Math.floor((now - growth.firstAt) / DAY_MS)
}

/** One figure of the session's line, yellow from the word "long" and red from "extremely long". */
export type LengthPart = { text: string; color?: 'yellow' | 'red' }

// What the session's line calls a session, one word per step passed: the card's compaction levels with one
// step below them. A long session's transcript grows by about 10 MB per compaction (7 to 11 measured past
// 30 compactions), so the size steps follow from the counts and both figures reach a word at about the same
// time. The card's own size levels stay apart: they mark what opening the file costs.
const LENGTHS = ['short', 'average', 'long', 'very long', 'extremely long', 'massive', 'titanic']
const COMPACTION_STEPS = [3, ...COMPACTION_LEVELS]
const MB_PER_COMPACTION = 10
const SIZE_STEPS_MB = COMPACTION_STEPS.map(count => count * MB_PER_COMPACTION)
const YELLOW_STEP = 2
const RED_STEP = 4

function stepsPassed(value: number, steps: number[]): number {
  return steps.filter(step => value >= step).length
}

function toneOf(step: number): LengthPart['color'] {
  if (step >= RED_STEP) return 'red'
  return step >= YELLOW_STEP ? 'yellow' : undefined
}

/** The session's line: its compactions, its transcript's size, its age in days, and what they add up to. */
export function lengthParts(growth: Growth, now: number): LengthPart[] {
  const count = stepsPassed(growth.compactions, COMPACTION_STEPS)
  const size = stepsPassed(growth.bytes / MB, SIZE_STEPS_MB)
  const step = Math.max(count, size)
  const hint = step >= RED_STEP ? ', a fresh session helps' : ''
  const days = daysOf(growth, now)
  return [
    { text: `${growth.compactions} compaction${growth.compactions === 1 ? '' : 's'}`, color: toneOf(count) },
    { text: `${sizeText(growth.bytes)} transcript`, color: toneOf(size) },
    ...(days >= 1 ? [{ text: `${days} day${days === 1 ? '' : 's'}` }] : []),
    { text: `${LENGTHS[step]}${hint}`, color: toneOf(step) },
  ]
}

/** The card's words, with the figures measured now. */
export function noticeText(growth: Growth, now: number): string {
  const days = daysOf(growth, now)
  const span = days >= 1 ? ` over ${days} day${days === 1 ? '' : 's'}` : ''
  const times = growth.compactions === 1 ? 'once' : `${growth.compactions} times`
  return (
    `This session has compacted ${times}${span}, and its transcript is ${sizeText(growth.bytes)}. ` +
    'Each compaction summarizes the one before, so older details fade, and re-opening the session reads the ' +
    'whole file. A fresh session would start from a clean context. Closing stays your call.'
  )
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function growthOf(value: unknown): Growth | undefined {
  const { bytes, offset, compactions, firstAt } = (value ?? {}) as Record<string, unknown>
  if (!isCount(bytes) || !isCount(offset) || !isCount(compactions)) return undefined
  return { bytes, offset, compactions, firstAt: isCount(firstAt) ? firstAt : undefined }
}

/** The growth reader's answer, or undefined when it is not one. */
export function parseGrowth(text: string): Growth | undefined {
  return growthOf(parsed(text))
}

/** The saved readings, or undefined when the text is not one. */
export function parseFreshStart(text: string): FreshStart | undefined {
  const value = parsed(text)
  const growth = growthOf(value?.growth)
  const { compactions, sizeMb } = (value?.shown ?? {}) as Record<string, unknown>
  if (!growth || !isCount(compactions) || !isCount(sizeMb)) return undefined
  return { growth, shown: { compactions, sizeMb } }
}
