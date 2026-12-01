// A PR opens only after its first round's research: the distinct web lookups the main session ran since it
// last opened one. A PR that brings nothing new (a cascade) opens without them and keeps them. Memory only, so
// a restarted session researches again.

import type { EngineInterface } from 'claude-code'

import { isPrCreate } from './command'
import { freshPrCommand } from './nothing-new'
import { lonePlainWords } from './plain'
import { prCreateRefusal, SOURCES_NEEDED, withTopic } from './rounds'

const counted = { topics: [] as string[] }
// The command the last opening that brought nothing new runs, until that command runs or the next opening is
// checked.
let exemptCommand: string | undefined

/** One more web lookup of the main session, counted once per topic, up to the ones a PR needs. */
export function noteFirstRoundLookup(topic: string): void {
  counted.topics = withTopic(counted.topics, topic, SOURCES_NEEDED + 1) ?? counted.topics
}

const isOpening = (agentId: unknown, command: string, isPowerShell: boolean) =>
  agentId === undefined && isPrCreate(command, isPowerShell)

// Whether a word names another branch or repo: `--head` and `--repo`, with or without a value, and a
// single-dash word holding `H` or `R`, since pflag reads `-Hx`, `-dH` and `-Rowner/repo` as those flags.
function namesOtherBranchOrRepo(word: string): boolean {
  if (/^--(?:head|repo)(?:=|$)/.test(word)) return true
  return /^-[^-]/.test(word) && /[HR]/.test(word)
}

// The words after `gh pr create` when the command is exactly one such step in the session's folder, or undefined.
// A `cd` or other step before it, a PowerShell call, or a word naming another branch or repo keeps the research.
function plainCreateArgs(command: string, isPowerShell: boolean): string[] | undefined {
  const words = isPowerShell ? null : lonePlainWords(command)
  if (!words) return undefined
  const [gh, pr, create, ...rest] = words
  const isCreate = gh?.text === 'gh' && pr?.text === 'pr' && create?.text === 'create'
  if (!isCreate || rest.some(word => namesOtherBranchOrRepo(word.text))) return undefined
  return rest.map(word => word.text)
}

/** What a main-session `gh pr create` does before it runs: refused, or run as `command` instead. */
export type Opening = { deny?: string; command?: string }

/**
 * The verdict on a main-session `gh pr create` before it runs. Without its first round's research it is refused.
 * A PR whose branch brings nothing new runs as `command` instead, which opens that branch, and is remembered
 * for `noteOpened`.
 */
export async function openingRefusal(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
): Promise<Opening> {
  if (!isOpening(agentId, command, isPowerShell)) return {}
  const args = plainCreateArgs(command, isPowerShell)
  exemptCommand = args === undefined ? undefined : await freshPrCommand($, args)
  if (exemptCommand !== undefined) return { command: exemptCommand }
  return { deny: counted.topics.length < SOURCES_NEEDED ? prCreateRefusal(counted.topics) : undefined }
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
