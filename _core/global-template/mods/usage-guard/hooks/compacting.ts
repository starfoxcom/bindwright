import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { PauseArm } from '../types'
import type { CompactOutcome, Fill } from './compact'
import {
  isPastSetting,
  measured,
  outcomeMark,
  outcomeOf,
  outcomeText,
  PAUSE_INSTRUCTIONS,
  shouldCompactAtPause,
} from './compact'
import { readPause } from './files'
import { live } from './live'
import { owePauseCompaction, readSavedPauseArm } from './pausearm'
import { type Pause, resetKey } from './plan'
import { localTime, notice, setStatus } from './say'

// Compacting the session: after a wrap-up's turn when the pause calls for it, at the wake when that one was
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
async function compactNow($: EngineInterface, owe: () => void, pausedUntil?: string) {
  const before = (await readFill($))?.tokens
  let outcome: CompactOutcome
  try {
    outcome = outcomeOf(await $.session.compact({ instructions: PAUSE_INSTRUCTIONS }), before)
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
    await notice($, `It compacts at the wake, ${pausedUntil}, before the resume.`)
  }
}

/** Whether this session owes `pause`'s wake a compaction, in the context it was owed for (a /clear since then
 * emptied it). Read from the resume in state, or from its saved copy, which outlives every hand-off that ends the
 * resume in state, such as a switch that holds it for an arm set by hand. */
async function isCompactOwedAt($: EngineInterface, pause: Pause, arm?: PauseArm): Promise<boolean> {
  const owedIn = arm?.compactOwedIn ?? (await readSavedPauseArm($, resetKey(pause)))?.compactOwedIn
  return owedIn !== undefined && owedIn === (await $.session.id())
}

// A wake's compaction that outlasts this, from when its lease was taken, is given up and the wake goes on without it.
const WAKE_COMPACT_LIMIT_MS = 10 * 60_000
// A lease is taken over only this long after its holder gave up, so two compactions never run side by side.
const LEASE_MS = WAKE_COMPACT_LIMIT_MS + 60_000

// Which instance pays a wake's compaction. In plugin state, so the instances a hot reload leaves running side by side
// share it, and gone after a restart, so a compaction a closed session never finished is tried again.
const wakeCompact = atom({ plugin: 'usage-guard', key: 'wakeCompact' } as const, null)

type Lease = 'mine' | 'another' | 'paid'

// The lease taken is named by its start, which only its holder may mark paid.
async function takeLease($: EngineInterface, key: string): Promise<{ lease: Lease; startedAt: number }> {
  const now = await $.clock.now()
  let lease: Lease = 'mine'
  await update($, wakeCompact, held => {
    if (held?.key !== key) return { key, startedAt: now }
    if (held.isPaid) lease = 'paid'
    else if (now - held.startedAt < LEASE_MS) lease = 'another'
    else return { key, startedAt: now }
    return held
  })
  return { lease, startedAt: now }
}

// How often a wake waiting on another instance's compaction looks again.
const LEASE_POLL_MS = 5_000

/**
 * Pays the compaction `pause` owes this session before its wake takes any claim or clears any record, then runs
 * `wake` again: a session closed meanwhile meets its wake as if it never came. A wake that finds another instance
 * paying (a hot reload's twin, or another wake of this session) runs again once that is paid, and its claims
 * decide from there. True when this took the wake over.
 */
export async function compactBeforeWake(
  $: EngineInterface,
  pause: Pause,
  arm: PauseArm | undefined,
  wake: () => Promise<void>,
): Promise<boolean> {
  if (!(await isCompactOwedAt($, pause, arm))) return false
  const key = resetKey(pause)
  const { lease, startedAt } = await takeLease($, key)
  if (lease === 'paid') return false
  const again = () => void wake().catch(() => undefined)
  if (lease === 'another') {
    $.clock.after(LEASE_POLL_MS, again)
    return true
  }
  // From a timer: a wake can come inside a turn's hook, where the engine refuses a compaction.
  $.clock.after(COMPACT_DELAY_MS, () => void payAtWake($, key, startedAt).catch(() => undefined).then(again))
  return true
}

// Only while the context is still past the setting: one compacted since the refusal, by any path, owes nothing. A
// turn running by then skips it, since the person is back and that turn has read the context already.
async function payAtWake($: EngineInterface, key: string, startedAt: number): Promise<void> {
  try {
    if (!isPastSetting(await readFill($), live.compactAbovePercent)) return
    const left = Math.max(0, startedAt + WAKE_COMPACT_LIMIT_MS - (await $.clock.now()))
    const limit = new Promise<void>(done => $.clock.after(left, () => done()))
    await Promise.race([compactNow($, () => undefined), limit])
  } finally {
    // Only its own lease: one taken over after this gave up is the new holder's to mark.
    await update($, wakeCompact, held =>
      held?.key === key && held.startedAt === startedAt ? { ...held, isPaid: true } : held,
    )
  }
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
  const run = owed || isArmOwed ? () => compactOwed($, owed, isArmOwed) : undefined
  if (run) $.clock.after(COMPACT_DELAY_MS, () => void run().catch(() => undefined))
}
