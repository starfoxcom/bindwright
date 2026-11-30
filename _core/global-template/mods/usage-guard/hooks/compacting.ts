import type { EngineInterface } from 'claude-code'

import type { CompactOutcome, Fill } from './compact'
import {
  isPastSetting,
  measured,
  outcomeMark,
  outcomeOf,
  outcomeText,
  PAUSE_INSTRUCTIONS,
  RESUMED_INSTRUCTIONS,
  shouldCompactAtPause,
} from './compact'
import { readPause } from './files'
import { live } from './live'
import { owePauseCompaction, readSavedPauseArm, settlePauseCompaction } from './pausearm'
import { type Pause, resetKey } from './plan'
import { localTime, notice, setStatus } from './say'

// Compacting the session: after a wrap-up's turn when the pause calls for it, after the wake when that one was
// refused, when the arm tool asks, and measuring what the first reply after it shows.

// A beat after a command or the wrap-up's turn ends before compacting, so the engine is between turns.
const COMPACT_DELAY_MS = 1_000

// Measured against the compaction window, as the context meter is; the model's whole window stands in
// when the engine reports none. The plain summary is estimated locally and costs nothing. The percent stays
// unrounded, so a fill just under the compaction setting never rounds up past it.
async function readFill($: EngineInterface): Promise<Fill | undefined> {
  try {
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const size = context.breakdown?.rawMaxTokens ?? context.window
    if (context.tokens === undefined || !size) return undefined
    return { tokens: context.tokens, percent: (context.tokens / size) * 100 }
  } catch {
    return undefined
  }
}

// Never from a command or a turn's own hook, which the engine refuses: always from a timer after it. The
// engine also refuses while a turn runs: that refusal is handed to `owe`, which keeps the compaction for the
// turn's end, and undefined comes back. Any other refusal, like a hook's veto, is reported. How it went is a
// note in the transcript, and /usage-guard repeats it, since a note may not reach every surface.
async function compactNow(
  $: EngineInterface,
  owe: () => void,
  pausedUntil?: string,
  instructions = PAUSE_INSTRUCTIONS,
) {
  const before = (await readFill($))?.tokens
  let outcome: CompactOutcome
  try {
    outcome = outcomeOf(await $.session.compact({ instructions }), before)
  } catch (err) {
    if (live.isTurnRunning) return void owe()
    outcome = { kind: 'not-run', reason: err instanceof Error ? err.message : String(err) }
  }
  live.measuring = outcome.kind === 'measuring' ? { before: outcome.before, pausedUntil } : undefined
  await reportCompaction($, outcome)
  return outcome
}

async function reportCompaction($: EngineInterface, outcome: CompactOutcome): Promise<void> {
  live.lastCompaction = `${localTime(await $.clock.now())}: ${outcomeText(outcome)}`
  await notice($, outcomeText(outcome))
}

// The first reply after a compaction carries its real size: only then is it called freed or not.
export async function measureCompaction($: EngineInterface): Promise<void> {
  const pending = live.measuring
  const after = pending && (await readFill($))?.tokens
  if (!pending || after === undefined) return
  live.measuring = undefined
  if (pending.before === undefined) return
  const outcome = measured(pending.before, after)
  await reportCompaction($, outcome)
  if (pending.pausedUntil && live.isStatusShown)
    setStatus($, `Plan limit near: paused until ${pending.pausedUntil} · ${outcomeMark(outcome)}`)
}

// Compacts while the cache is warm, so the wake starts from the summary. A pause's compaction runs only when
// the setting and the time to the wake say it is worth it; one the arm tool was asked for always runs.
async function compactOwed($: EngineInterface, owed: Pause | undefined, isAsked: boolean): Promise<void> {
  const found = owed && (await readPause($))
  const pause = owed && found?.status === 'active' && resetKey(found) === resetKey(owed) ? found : undefined
  const now = await $.clock.now()
  const isWorth = pause && shouldCompactAtPause(await readFill($), live.compactAbovePercent, pause.wakeAt, now)
  if (!isAsked && !isWorth) return
  const pausedUntil = pause && localTime(pause.wakeAt)
  const outcome = await compactNow($, () => keepOwed(owed, isAsked), pausedUntil)
  if (outcome && pausedUntil) setStatus($, `Plan limit near: paused until ${pausedUntil} · ${outcomeMark(outcome)}`)
  // Refused, as for the very limit the pause is for, which the share above the wrap-up line may not cover.
  if (pause && isWorth && outcome?.kind === 'not-run' && (await owePauseCompaction($, pause))) {
    await notice($, `It is tried again once this session resumes at ${pausedUntil}.`)
  }
}

// The compaction a refused pause owed, tried once at the first turn end after this session's own resume went out,
// so the resume itself goes on as it always does and the turns after it read the summary. Only that resume sets the
// mark: another session taking this one's work over, or this one reopened after the wake, never does. Owed only in
// the context it was owed for (a /clear since then emptied it) and while the resume was not cancelled. Settled after
// that one try, whatever it brought, or with no try when the context is under the setting by then (compacted by
// another path); only a turn running leaves it for the next turn's end.
async function payOwedAfterWake($: EngineInterface): Promise<void> {
  // Taken before the first await, so a turn end while this one runs finds nothing to pay.
  const key = live.resumedForKey
  live.resumedForKey = undefined
  if (key === undefined) return
  const saved = await readSavedPauseArm($, key)
  if (!saved || saved.isDeclined || saved.compactOwedIn !== (await $.session.id())) return
  if (isPastSetting(await readFill($), live.compactAbovePercent)) {
    const outcome = await compactNow($, () => undefined, undefined, RESUMED_INSTRUCTIONS)
    // A newer resume's own mark stands.
    if (!outcome) return void (live.resumedForKey ??= key)
  }
  await settlePauseCompaction($, key)
}

// Owed again for the next turn's end. A compaction a wrap-up started meanwhile owes stands, being the newer.
function keepOwed(owed: Pause | undefined, isAsked: boolean): void {
  live.compactAfterTurn ??= owed
  live.isArmCompactOwed ||= isAsked
}

/** The compaction `/usage-guard arm ... compact` asks for, a beat after the command: a turn that starts
 * first keeps it for that turn's end, as a compaction the arm tool asks for. */
export function compactSoon($: EngineInterface): void {
  $.clock.after(COMPACT_DELAY_MS, () => void compactNow($, () => keepOwed(undefined, true)).catch(() => undefined))
}

// Taken before the turn's own wrap-up starts, so a wrap-up started at this turn's end waits for its own.
export function scheduleOwedCompaction($: EngineInterface): void {
  const owed = live.compactAfterTurn
  const isArmOwed = live.isArmCompactOwed === true
  live.compactAfterTurn = undefined
  live.isArmCompactOwed = false
  const run = owed || isArmOwed ? () => compactOwed($, owed, isArmOwed) : () => payOwedAfterWake($)
  $.clock.after(COMPACT_DELAY_MS, () => void run().catch(() => undefined))
}
