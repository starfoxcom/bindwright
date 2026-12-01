// A PR opens only after its first round's research: the distinct web lookups the main session ran since it last
// opened one. A PR that brings nothing new opens without them when its command names its repo and head, and its
// merge then waits for the tip its check saw, or for the lookups. Memory only, so a restarted session researches
// again.

import type { EngineInterface } from 'claude-code'

import { isPrCreate, mergedNumber } from './command'
import { freshTip } from './nothing-new'
import { lonePlainWords } from './plain'
import { prCreateRefusal, SOURCES_NEEDED, withTopic } from './rounds'

const counted = { topics: [] as string[] }
// A PR that opened without research: the repo and number it opened under, and the tip its check saw.
type FreshPin = { repo: string; number: number; tip: string }
const freshPins: FreshPin[] = []
// The opening whose check passed, until its command runs.
let pending: { command: string; repo: string; tip: string } | undefined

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
 * names its repo and head, for a branch that brings nothing new, opens without it, and its merge waits for the
 * tip its check saw (see `mergeRefusal`).
 */
export async function openingRefusal(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
): Promise<string | undefined> {
  if (!isOpening(agentId, command, isPowerShell)) return undefined
  pending = undefined
  const named = namedRepoAndHead(plainCreateWords(command, isPowerShell) ?? [])
  if (named !== undefined) {
    const tip = await freshTip($, named.repo, named.head)
    if (tip !== undefined) {
      pending = { command, repo: named.repo, tip }
      return undefined
    }
  }
  return counted.topics.length < SOURCES_NEEDED ? prCreateRefusal(counted.topics) : undefined
}

/**
 * A main-session `gh pr create` ran, and `prUrl` is the PR URL it printed when it opened one. A PR opened on a
 * check that passed is pinned to the tip the check saw; any other PR owes the lookups, so they are cleared. The
 * lookups of a check that passed stay for the next PR. `--help`, `--dry-run` and other runs print no address.
 */
export function noteOpened(agentId: unknown, command: string, isPowerShell: boolean, prUrl: string | undefined): void {
  if (!isOpening(agentId, command, isPowerShell)) return
  const checked = pending?.command === command ? pending : undefined
  pending = undefined
  const opened = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(prUrl ?? '')
  if (opened === null) return
  if (checked !== undefined) freshPins.push({ repo: opened[1] ?? '', number: Number(opened[2]), tip: checked.tip })
  else counted.topics = []
}

// Whether the command is one plain `gh pr merge` step whose `--match-head-commit` (two words, or with `=`) names
// `tip` and no other value: GitHub then refuses the merge when commits arrived after the check. Words outside
// such a step, as in a compound command, never count.
function namesTip(command: string, isPowerShell: boolean, tip: string): boolean {
  const words = (isPowerShell ? null : lonePlainWords(command))?.map(word => word.text) ?? []
  if (words[0] !== 'gh' || words[1] !== 'pr' || words[2] !== 'merge') return false
  const values = words.flatMap((word, index) => {
    if (word === '--match-head-commit') return [words[index + 1] ?? '']
    return word.startsWith('--match-head-commit=') ? [word.slice('--match-head-commit='.length)] : []
  })
  return values.length > 0 && values.every(value => value === tip)
}

// The pins a merge covers: the PR it names, or every pin when it names none (the branch's own PR).
function pinsOf(number: number): FreshPin[] {
  return number === 0 ? [...freshPins] : freshPins.filter(pin => pin.number === number)
}

function freshMergeRefusal(pin: FreshPin): string {
  return (
    `PR #${pin.number} opened without research because it brought nothing new at ${pin.tip}. Merge it with ` +
    `--match-head-commit ${pin.tip} so GitHub refuses the merge if commits arrived since, or run the lookups first.`
  )
}

/**
 * The refusal for a main-session merge of a PR opened without research, or undefined. The merge runs when it
 * names the tip its check saw, or when the first round's lookups are complete.
 */
export function mergeRefusal(agentId: unknown, command: string, isPowerShell: boolean): string | undefined {
  const number = agentId === undefined ? mergedNumber(command, isPowerShell) : undefined
  if (number === undefined || counted.topics.length >= SOURCES_NEEDED) return undefined
  const pin = pinsOf(number).find(found => !namesTip(command, isPowerShell, found.tip))
  return pin === undefined ? undefined : freshMergeRefusal(pin)
}

/**
 * A merge ran, and this returns the PR number it names, as `mergedNumber` does. A main-session merge's PRs leave
 * the pins; one that went through on the lookups owes them again, since those lookups paid for that PR.
 */
export function noteMerged(agentId: unknown, command: string, isPowerShell: boolean): number | undefined {
  const number = mergedNumber(command, isPowerShell)
  if (number === undefined || agentId !== undefined) return number
  const covered = pinsOf(number)
  if (covered.some(pin => !namesTip(command, isPowerShell, pin.tip))) counted.topics = []
  for (const pin of covered) freshPins.splice(freshPins.indexOf(pin), 1)
  return number
}
