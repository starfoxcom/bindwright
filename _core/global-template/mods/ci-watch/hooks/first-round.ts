// A PR opens only after its first round's research: the distinct web lookups the main session ran since it
// last opened one. A PR that brings nothing new (a cascade) opens without them and keeps them. Memory only, so
// a restarted session researches again.

import type { EngineInterface } from 'claude-code'

import { bringsNothingNew } from './branch'
import { isPrCreate } from './command'
import { prCreateRefusal, SOURCES_NEEDED, withTopic } from './rounds'

const counted = { topics: [] as string[] }
// The command of the last opening that brought nothing new, until that command runs or the next opening is checked.
let exemptCommand: string | undefined

/** One more web lookup of the main session, counted once per topic, up to the ones a PR needs. */
export function noteFirstRoundLookup(topic: string): void {
  counted.topics = withTopic(counted.topics, topic, SOURCES_NEEDED + 1) ?? counted.topics
}

const isOpening = (agentId: unknown, command: string, isPowerShell: boolean) =>
  agentId === undefined && isPrCreate(command, isPowerShell)

// The command must read as a plain `gh pr create` in the session's folder: no `cd` before it, no other head
// or repo named, and not the PowerShell tool, whose folder may differ. Anything else keeps the research.
const PLAIN_CREATE = /^gh\s+pr\s+create(?:\s|$)/
const NAMES_OTHER_BRANCH = /(?:^|\s)(?:--head|-H|--repo|-R)(?=[\s=]|$)/

async function mayOpenWithoutResearch($: EngineInterface, command: string, isPowerShell: boolean): Promise<boolean> {
  const isPlain = !isPowerShell && PLAIN_CREATE.test(command.trim()) && !NAMES_OTHER_BRANCH.test(command)
  return isPlain && (await bringsNothingNew($))
}

/**
 * The refusal for a main-session `gh pr create` that comes before its research, or undefined. A PR whose
 * branch brings nothing new opens without it, and its command is remembered for `noteOpened`.
 */
export async function openingRefusal(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
): Promise<string | undefined> {
  if (!isOpening(agentId, command, isPowerShell)) return undefined
  exemptCommand = (await mayOpenWithoutResearch($, command, isPowerShell)) ? command : undefined
  if (exemptCommand !== undefined) return undefined
  return counted.topics.length < SOURCES_NEEDED ? prCreateRefusal(counted.topics) : undefined
}

/**
 * A main-session `gh pr create` printed the new PR's address, so a PR opened: the next one waits for
 * research of its own. `--help`, `--dry-run` and other runs that open none print no address. A research-free
 * opening keeps the lookups for the next PR.
 */
export function noteOpened(agentId: unknown, command: string, isPowerShell: boolean, hasPrUrl: boolean): void {
  if (!isOpening(agentId, command, isPowerShell)) return
  const isExempt = command === exemptCommand
  exemptCommand = undefined
  if (hasPrUrl && !isExempt) counted.topics = []
}
