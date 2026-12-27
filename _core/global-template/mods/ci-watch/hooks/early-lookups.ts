// The main session's latest web lookups with their times, so a step back counts those made since its round's
// first check failed: a session can read a red review long before the last check settles.

import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import { noteFirstRoundLookup } from './first-round'
import { SOURCES_NEEDED, type StepBack, withTopic } from './rounds'
import { FAILED } from './settle'

/** Lookups kept, far more than one step back takes. */
const KEPT = 50
let recent: readonly { topic: string; at: number }[] = []

/** Counts a main-session lookup toward the next PR's research, and keeps it for a round that turns out red. */
export async function noteLookup($: EngineInterface, topic: string): Promise<void> {
  noteFirstRoundLookup(topic)
  const at = await $.clock.now()
  // Read and written in one step, since searches sent together all wait on the clock at once.
  recent = [...recent, { topic, at }].slice(-KEPT)
}

/**
 * When the first failed check on the PR's head finished, as GitHub reports it. Undefined when the read fails,
 * when no failed check has a time, and, without asking GitHub, while no lookup is kept.
 */
export async function firstFailureAt($: EngineInterface, watch: Watch): Promise<number | undefined> {
  if (recent.length === 0) return undefined
  const args = ['gh', 'pr', 'checks', String(watch.number), '--repo', watch.repo, '--json', 'bucket,completedAt']
  try {
    const { stdout } = await $.process.run(args, { timeoutMs: 30_000 })
    const rows = JSON.parse(stdout) as { bucket: string; completedAt?: string }[]
    // A commit status has no finish time: gh prints the year 1 for it.
    const times = rows.filter(row => FAILED.has(row.bucket)).map(row => Date.parse(row.completedAt ?? ''))
    const known = times.filter(time => time > 0)
    return known.length > 0 ? Math.min(...known) : undefined
  } catch {
    return undefined
  }
}

/** The step back a red round latches, with the distinct lookups since `from` counted: none latched once they
 * are enough, and none counted when `from` is unknown. */
export function latchedStepBack(from: number | undefined): StepBack {
  const made = from === undefined ? [] : recent.filter(lookup => lookup.at >= from)
  const topics = made.reduce<string[] | undefined>((all, { topic }) => all && withTopic(all, topic), [])
  return { stepBackTopics: topics, stepBackNeeded: topics && SOURCES_NEEDED }
}
