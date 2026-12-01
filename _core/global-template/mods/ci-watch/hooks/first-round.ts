// A PR opens only after its first round's research: the distinct web lookups the main session ran since it last
// opened one. A PR that brings nothing new opens without them when its command names its repo and head (see
// nothing-new.ts). `counted` and `passed` live in memory, so losing them fails closed: a restarted session
// researches again.

import type { EngineInterface } from 'claude-code'

import { isPrCreate } from './command'
import { bringsNothingNew } from './nothing-new'
import { lonePlainWords } from './plain'
import { prCreateRefusal, SOURCES_NEEDED, withTopic } from './rounds'

const counted = { topics: [] as string[] }
// One entry per opening whose check passed, its command, until that opening's run is noted: it keeps the lookups.
// Each call holds its own entry, so openings in flight together never take each other's.
const passed: string[] = []

// Takes one entry for `command` off `passed`, and says whether there was one.
function takePassed(command: string): boolean {
  const at = passed.indexOf(command)
  if (at >= 0) passed.splice(at, 1)
  return at >= 0
}

/** One more web lookup of the main session, counted once per topic, up to the ones a PR needs. */
export function noteFirstRoundLookup(topic: string): void {
  counted.topics = withTopic(counted.topics, topic, SOURCES_NEEDED + 1) ?? counted.topics
}

const isOpening = (agentId: unknown, command: string, isPowerShell: boolean) =>
  agentId === undefined && isPrCreate(command, isPowerShell)

const REPO_NAME = /^[\w.-]+\/[\w.-]+$/
// A single-dash word holding `H` or `R` names a branch or repo under pflag's grouping (`-Hx`, `-dH`, `-Rowner/repo`).
const isShortNamer = (word: string) => /^-[^-]/.test(word) && /[HR]/.test(word)

/**
 * The `--repo` and `--head` a `gh pr create` names, each as two words, or undefined. Any other spelling (`=`, a
 * single-dash word with H or R), a repeat, a missing one, or a value GitHub would not take (not `owner/repo`, a
 * branch starting with `-` or holding `:`, a fork's `owner:branch`) counts as no.
 */
function namedRepoAndHead(words: readonly string[]): { repo: string; head: string } | undefined {
  const repos: string[] = []
  const heads: string[] = []
  for (const [index, word] of words.entries()) {
    if (/^--(?:repo|head)=/.test(word) || isShortNamer(word)) return undefined
    if (word === '--repo') repos.push(words[index + 1] ?? '')
    if (word === '--head') heads.push(words[index + 1] ?? '')
  }
  const repo = repos[0] ?? ''
  const head = heads[0] ?? ''
  const isNamed = repos.length === 1 && heads.length === 1 && REPO_NAME.test(repo)
  return isNamed && head !== '' && !head.startsWith('-') && !head.includes(':') ? { repo, head } : undefined
}

// The words after `gh pr create` when the command is exactly one such step in the session's folder, or undefined.
// A `cd` or other step before it, and the PowerShell tool, whose folder may differ, keep the research.
function plainCreateWords(command: string, isPowerShell: boolean): string[] | undefined {
  const words = isPowerShell ? null : lonePlainWords(command)
  const [gh, pr, create, ...rest] = words ?? []
  const isCreate = gh?.text === 'gh' && pr?.text === 'pr' && create?.text === 'create'
  return isCreate ? rest.map(word => word.text) : undefined
}

/**
 * The refusal for a main-session `gh pr create` that comes before its research, or undefined. A command that
 * names its repo and head, for a branch that brings nothing new, opens without the research.
 */
export async function openingRefusal(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
): Promise<string | undefined> {
  if (!isOpening(agentId, command, isPowerShell)) return undefined
  const named = namedRepoAndHead(plainCreateWords(command, isPowerShell) ?? [])
  if (named !== undefined && (await bringsNothingNew($, named.repo, named.head))) {
    passed.push(command)
    return undefined
  }
  // An entry an earlier run of the same command left, refused before it ran, must not count for this one.
  while (takePassed(command));
  return counted.topics.length < SOURCES_NEEDED ? prCreateRefusal(counted.topics) : undefined
}

/**
 * A main-session `gh pr create` ran, and `hasPrUrl` says it printed a new PR's address, so a PR opened: the next
 * one waits for research of its own, unless this one opened without research. `--help`, `--dry-run` and other runs
 * that open none print no address.
 */
export function noteOpened(agentId: unknown, command: string, isPowerShell: boolean, hasPrUrl: boolean): void {
  if (!isOpening(agentId, command, isPowerShell)) return
  const isExempt = takePassed(command)
  if (hasPrUrl && !isExempt) counted.topics = []
}
