import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Budgets, PlanWindow } from '../types'
import { awayNotice } from './away'
import { lengthParts } from './freshstart'
import type { Growth } from './freshstart'
import { shortLocal } from './plan'

// Written by register.ts; each file names the state with its own literal reference.
const budgets = atom({ plugin: 'session-facts', key: 'budgets' } as const, null)
const freshStart = atom({ plugin: 'session-facts', key: 'freshStart' } as const, null)
const awayState = atom({ plugin: 'session-facts', key: 'away' } as const, null)
const growthState = atom({ plugin: 'session-facts', key: 'growth' } as const, null)

type Ui = ReturnType<EngineInterface['ui']['resolve']>

/** The length kept for the session on screen, or null: one kept for another session is never shown. */
export async function growthOnScreen($: EngineInterface): Promise<Growth | null> {
  const held = await read($, growthState)
  return held && held.sessionId === (await $.session.id()) ? held.reading : null
}

export type Tone = 'red' | 'yellow' | 'green'
/** A piece of a chip drawn in its own color; one without takes the chip's. */
export type Part = { text: string; color?: Tone | 'gray' }
export type Chip = { text: string; color?: Tone; parts?: Part[] }

const BAR_CELLS = 10
const SQUARES: Record<Tone, string> = { green: '🟩', yellow: '🟨', red: '🟥' }
const PLAN_NAMES: Record<string, string> = { five_hour: '5h', seven_day: 'week' }

function thousands(tokens: number): string {
  return `${Math.round(tokens / 1000)}k`
}

export { shortLocal }

/** Where the fill turns yellow when no compaction runs between turns (the tasks mod is off or absent). */
const YELLOW_WITHOUT_LINE = 0.75
const TICK = '┊'
/** What the row and the phone text add once the fill passes the line: a turn's end may compact from here. */
export const PAST_LINE_NOTE = ' · may compact at turn end'

/**
 * How full the context is against the compaction point: red at nine tenths, yellow from `line`, where a
 * turn's end may compact the session (the tasks mod's `compactAtPercent`), or from three quarters without one.
 */
export function fillTone(ratio: number, line?: number): Tone {
  return ratio >= 0.9 ? 'red' : ratio >= (line ?? YELLOW_WITHOUT_LINE) ? 'yellow' : 'green'
}

// The bar's cells from `from` up to `to`: the filled ones in the fill's tone, then the empty ones in gray.
function cellParts(filled: number, [from, to]: [number, number], [full, empty]: string[], tone: Tone): Part[] {
  return [
    { text: (full ?? '').repeat(Math.max(0, Math.min(filled, to) - from)), color: tone },
    { text: (empty ?? '').repeat(Math.max(0, to - Math.max(filled, from))), color: 'gray' },
  ]
}

/**
 * Context fill against the compaction point, so 100% is where the session compacts; the full window
 * stands in only when no compaction point is known. The bar and the percentage share that one ratio.
 * The row draws the filled cells in the fill's tone, with a tick before the cell that holds `line`, the
 * share from which a turn's end may compact the session; the facts line, read on the phone where text has no
 * color, draws the same cells as colored squares (`isSquares`) with the same tick. Same figures, same tone.
 */
export function contextParts(
  tokens: number | undefined,
  size: number,
  compactsAt?: number,
  isSquares = false,
  line?: number,
): Part[] {
  if (tokens === undefined) return [{ text: 'ctx --' }]
  const ratio = Math.min(1, tokens / (compactsAt ?? size))
  const tone = fillTone(ratio, line)
  const filled = Math.min(BAR_CELLS, Math.max(0, Math.round(ratio * BAR_CELLS)))
  const glyphs = isSquares ? [SQUARES[tone], '⬜'] : ['▰', '▱']
  const left = compactsAt ? ` · ${thousands(Math.max(0, compactsAt - tokens))} to compact` : ''
  const tickAt = line !== undefined && line < 1 ? Math.floor(line * BAR_CELLS) : undefined
  const bar =
    tickAt === undefined
      ? cellParts(filled, [0, BAR_CELLS], glyphs, tone)
      : [
          ...cellParts(filled, [0, tickAt], glyphs, tone),
          { text: TICK, color: 'gray' as const },
          ...cellParts(filled, [tickAt, BAR_CELLS], glyphs, tone),
        ]
  return [{ text: 'ctx ' }, ...bar, { text: ` ${Math.round(ratio * 100)}%${left}` }]
}

export function contextText(
  tokens: number | undefined,
  size: number,
  compactsAt?: number,
  isSquares = false,
  line?: number,
): string {
  return contextParts(tokens, size, compactsAt, isSquares, line)
    .map(part => part.text)
    .join('')
}

/** Whether the fill is at the line or past it, so a turn's end may compact the session. */
export function isPastLine(b: Budgets): boolean {
  if (b.tokens === undefined || b.compactLine === undefined) return false
  return b.tokens / (b.compactsAt ?? b.size) >= b.compactLine
}

const JUST_COMPACTED_MS = 15 * 60_000

/**
 * ` · just compacted 09:00` for a quarter hour after a compaction, on the row and the facts line
 * alike: every figure in the compaction's summary is from before it ran.
 */
export function compactedMark(compactedAt: number | undefined, offsetMinutes: number, now: number): string {
  if (compactedAt === undefined || now - compactedAt >= JUST_COMPACTED_MS) return ''
  return ` · just compacted ${shortLocal(compactedAt, offsetMinutes).slice(4)}`
}

// The bar always carries the fill's tone; the words turn only once it needs an eye.
export function contextChip(b: Budgets, now: number): Chip {
  const mark = compactedMark(b.compactedAt, b.offsetMinutes, now)
  const note = isPastLine(b) ? PAST_LINE_NOTE : ''
  const parts = [...contextParts(b.tokens, b.size, b.compactsAt, false, b.compactLine), { text: note + mark }]
  const text = parts.map(part => part.text).join('')
  if (b.tokens === undefined) return { text, parts }
  const tone = fillTone(b.tokens / (b.compactsAt ?? b.size), b.compactLine)
  return { text, parts, color: tone === 'green' ? undefined : tone }
}

/** One chip per plan window; the reset time shows once a window passes the warning level. */
export function planChip(limit: PlanWindow, b: Budgets): Chip {
  const name = PLAN_NAMES[limit.kind] ?? limit.kind.replace(/_/g, '-')
  const used = Math.round(limit.percentUsed)
  if (used < b.planWarnAt) return { text: `${name} ${used}%` }
  const reset = limit.resetsAt ? ` → resets ${shortLocal(limit.resetsAt, b.offsetMinutes)}` : ''
  return { text: `${name} ${used}%${reset}`, color: used >= b.wrapUpAt ? 'red' : 'yellow' }
}

const CACHE_NOTICE_MS = 15 * 60_000
const MISS_NAMES: Record<string, string> = {
  expired: 'cache expired',
  early: 'cache broke early',
  short: 'cache lasts 5m',
}

/** A recent miss the API's counts confirmed, other than one that comes by design. */
function cacheNotice(b: Budgets, now: number): string | undefined {
  const check = b.cacheCheck
  if (!check?.miss || now - check.at >= CACHE_NOTICE_MS) return undefined
  return MISS_NAMES[check.miss]
}

/**
 * Quiet while the cache is warm. Near the end of its lifetime it counts down and names the cold
 * start: what the next request writes to the cache again if it expires. A conversation big enough
 * for Claude Code's idle compaction names that instead, uncolored, until its time passes with no
 * compaction. For a quarter hour after a confirmed miss it says what happened and what it cost.
 */
export function cacheChip(b: Budgets, now: number): Chip | undefined {
  if (b.cacheExpiresAt === undefined || b.tokens === undefined) return undefined
  const notice = cacheNotice(b, now)
  const minutes = Math.floor((b.cacheExpiresAt - now) / 60_000)
  const lead = notice ? `${notice} · ` : 'cache '
  if (minutes <= b.cacheWarnMinutes && b.idleCompactAt !== undefined && now < b.idleCompactAt) {
    return { text: `${lead}${minutes}m left · idle compact ~${shortLocal(b.idleCompactAt, b.offsetMinutes).slice(4)}` }
  }
  if (minutes <= b.cacheWarnMinutes) {
    const left = minutes <= 0 ? 'likely expired' : `${minutes}m left`
    const text = `${lead}${left} · cold start ${thousands(b.tokens)}`
    return { text, color: minutes <= 0 ? 'red' : 'yellow' }
  }
  if (!notice) return undefined
  const text = `${notice} · resent ${thousands(b.cacheCheck?.resent ?? 0)}`
  return { text, color: b.cacheCheck?.miss === 'expired' ? undefined : 'yellow' }
}

function phoneLengthLine(growth: Growth, now: number): string {
  const chips = lengthParts(growth, now)
  return `${SQUARES[chips.at(-1)?.color ?? 'green']} ${chips.map(chip => chip.text).join(' · ')}`
}

// When the session resumes is usage-guard's row to say, never this one's: one place names each wake.
export function chipsOf(b: Budgets, now: number): Chip[] {
  const cache = cacheChip(b, now)
  return [contextChip(b, now), ...b.limits.map(limit => planChip(limit, b)), ...(cache ? [cache] : [])]
}

const PHONE_NAMES: Record<string, string> = { five_hour: '5-hour', seven_day: 'week' }

// A plan window as ten squares in its chip's tone, with its reset time.
function phonePlanLine(limit: PlanWindow, b: Budgets): string {
  const name = PHONE_NAMES[limit.kind] ?? limit.kind.replace(/_/g, '-')
  const used = Math.round(limit.percentUsed)
  const tone = planChip(limit, b).color ?? 'green'
  const filled = Math.min(BAR_CELLS, Math.max(0, Math.round(used / 10)))
  const bar = SQUARES[tone].repeat(filled) + '⬜'.repeat(BAR_CELLS - filled)
  const reset = limit.resetsAt ? ` · resets ${shortLocal(limit.resetsAt, b.offsetMinutes)}` : ''
  return `${name} ${bar} ${used}%${reset}`
}

function phoneCacheLine(b: Budgets, now: number): string {
  const chip = cacheChip(b, now)
  if (chip) return `${chip.color ? `${SQUARES[chip.color]} ` : ''}${chip.text}`
  if (b.cacheExpiresAt === undefined) return 'cache --'
  return `cache: warm · ${Math.max(0, Math.floor((b.cacheExpiresAt - now) / 60_000))}m left`
}

/**
 * The budgets row as plain text for a phone chat, which draws no row: the same chips' figures and tones,
 * colour as squares, plus what the row keeps until it matters (every reset time, the cache's time left).
 * The session's own line follows once its length is known. While away mode is on it ends on the away line,
 * whether or not the budgets have been read.
 */
export function phoneText(
  b: Budgets | null,
  now: number,
  since: string | null = null,
  growth: Growth | null = null,
): string {
  const lines = b ? phoneBudgets(b, now) : ['The budgets are not read yet.']
  if (growth) lines.push(phoneLengthLine(growth, now))
  if (since) lines.push(`${SQUARES.yellow} ${awayNotice(since)}`)
  return lines.join('\n')
}

function phoneBudgets(b: Budgets, now: number): string[] {
  const note = isPastLine(b) ? PAST_LINE_NOTE : ''
  const mark = compactedMark(b.compactedAt, b.offsetMinutes, now)
  const context = contextText(b.tokens, b.size, b.compactsAt, true, b.compactLine) + note + mark
  const plans = b.limits.length > 0 ? b.limits.map(limit => phonePlanLine(limit, b)) : ['5-hour --', 'week --']
  const title = `📊 Budgets · ${shortLocal(now, b.offsetMinutes).slice(4)}`
  return [title, context, ...plans, phoneCacheLine(b, now)]
}

// The fresh-session card: information, so blue, staying in the band until the person dismisses it. It takes
// the other mods' card look, 30 to 64 columns wide, on the band's left edge under every row.
function drawFreshStart(ui: Ui, text: string, bodyColumns: number, onDismiss: () => unknown) {
  const { Box, Button, Text } = ui
  return (
    <Box
      key="session-facts-fresh"
      width={Math.max(30, Math.min(64, bodyColumns - 2))}
      flexDirection="column"
      borderStyle="double"
      borderColor="blue"
      backgroundColor="black"
      paddingX={1}
    >
      <Text bold color="black" backgroundColor="blue">
        {' SESSION FACTS '}
      </Text>
      <Text bold color="blue" wrap="wrap">
        {text}
      </Text>
      <Box key="session-facts-fresh-buttons">
        <Button key="session-facts-fresh-dismiss" label="Dismiss" variant="primary" onPress={onDismiss} />
      </Box>
    </Box>
  )
}

// Each card draws in one place: under every row (AbovePromptList) from Claude Code 2.1.330, the first
// build known to ask it, and in the mod's own row before that or when the build cannot say its version.
// The row and list hooks read the same check, so an earlier build that asks the list still draws it once.
/** Whether a Claude Code release (`2.1.330`, `2.1.330-dev`) draws the cards under every row. */
function isBandListedOn(base: string): boolean {
  const [major = 0, minor = 0, patch = 0] = base.split(/[.-]/).map(Number)
  return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 330)))
}

async function hasBandList($: EngineInterface): Promise<boolean> {
  try {
    return isBandListedOn((await $.session.version()).base ?? '')
  } catch {
    return false
  }
}

// In a narrow band (a side pane takes room) the row wraps by whole chips: a chip that does not fit moves
// to the next line in one piece. Only a chip wider than the band alone shrinks, cut short with an ellipsis.
function drawChips(ui: Ui, name: string, chips: Chip[]) {
  const { Box, Text } = ui
  return (
    <Box key={`session-facts-${name}`} flexWrap="wrap">
      {chips.map((chip, index) => (
        <Box key={`session-facts-${name}-chip-${index}`} flexShrink={1} minWidth={0}>
          <Text color={chip.color}>{index > 0 ? ' · ' : ''}</Text>
          {(chip.parts ?? [{ text: chip.text }])
            .filter(part => part.text)
            .map((part, at) => (
              <Text
                key={`session-facts-${name}-chip-${index}-${at}`}
                color={part.color ?? chip.color}
                wrap="truncate-end"
              >
                {part.text}
              </Text>
            ))}
        </Box>
      ))}
    </Box>
  )
}

// Away mode changes how every session works until the person ends it, so it has a row of its own.
function drawAway(ui: Ui, since: string) {
  return (
    <ui.Text key="session-facts-away" color="yellow" wrap="wrap">
      {`🚶 ${awayNotice(since)}`}
    </ui.Text>
  )
}

export function registerBudgetsView(on: On): void {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const inner = await next(e)
    if (e.props.hasSurvey) return inner
    const shown = await read($, budgets)
    const since = await read($, awayState)
    const growth = await growthOnScreen($)
    const notice = (await hasBandList($)) ? null : await read($, freshStart)
    if (!shown && !since && !growth && !notice) return inner
    const ui = $.ui.resolve(e)
    const now = await $.clock.now()
    const dismiss = () => update($, freshStart, () => null)
    return (
      <ui.Box flexDirection="column">
        {inner}
        {shown ? drawChips(ui, 'row', chipsOf(shown, now)) : null}
        {growth ? drawChips(ui, 'length', lengthParts(growth, now)) : null}
        {since ? drawAway(ui, since) : null}
        {notice ? drawFreshStart(ui, notice, e.props.bodyColumns, dismiss) : null}
      </ui.Box>
    )
  })

  // The fresh-session card, under every mod's row.
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    const rows = await next(e)
    if (e.props.hasSurvey || !(await hasBandList($))) return rows
    const notice = await read($, freshStart)
    if (!notice) return rows
    const ui = $.ui.resolve(e)
    const dismiss = () => update($, freshStart, () => null)
    return (
      <ui.Box flexDirection="column">
        {rows}
        {drawFreshStart(ui, notice, e.props.bodyColumns, dismiss)}
      </ui.Box>
    )
  })
}
