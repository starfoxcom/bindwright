// A PR opens only after its first round's research: the distinct web lookups the main session ran since it last
// opened one. A PR that brings nothing new opens without them when its command names its repo and head, and a pin
// then holds its merge to the tip its check saw, or to the lookups. Pins are kept in a file, so a restarted session
// keeps them; the lookups are memory only, so a restarted session researches again.

import type { EngineInterface } from 'claude-code'

import { isPreview, isPrCreate, mergedNumber } from './command'
import { addPin, dropClosedPins, type FreshPin, readPins, removePins } from './fresh-pins'
import { freshTip } from './nothing-new'
import { lonePlainWords } from './plain'
import { prCreateRefusal, SOURCES_NEEDED, withTopic } from './rounds'

const counted = { topics: [] as string[] }
// The opening whose check passed, until its command runs.
let pending: { command: string; tip: string } | undefined
const FULL_ID = /^[0-9a-f]{40}$/
const MATCH_HEAD = '--match-head-commit'

// `gh pr create` prints the new PR's address on a line of its own; one inside a body it echoes does not count.
const PR_URL_LINE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\s*$/m

/** The PR URL a command's output prints when it opened a PR, not just previewed one; undefined otherwise. */
export function openedPrUrl(command: string, isPowerShell: boolean, output: unknown): string | undefined {
  const stdout = String((output as { stdout?: unknown } | undefined)?.stdout ?? '')
  return isPreview(command, isPowerShell) ? undefined : PR_URL_LINE.exec(stdout)?.[0].trim()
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
      pending = { command, tip }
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
export async function noteOpened(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
  prUrl: string | undefined,
): Promise<void> {
  if (!isOpening(agentId, command, isPowerShell)) return
  const checked = pending?.command === command ? pending : undefined
  pending = undefined
  const opened = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(prUrl ?? '')
  if (opened === null) return
  if (checked === undefined) counted.topics = []
  else await addPin($, { repo: opened[1] ?? '', number: Number(opened[2]), tip: checked.tip })
}

// The words of a command that is one plain Bash step, or undefined.
function plainWords(command: string, isPowerShell: boolean): string[] | undefined {
  return (isPowerShell ? null : lonePlainWords(command))?.map(word => word.text)
}

function isPlainMerge(words: readonly string[] | undefined): words is readonly string[] {
  return words?.[0] === 'gh' && words[1] === 'pr' && words[2] === 'merge'
}

// The PR a plain `gh pr merge` names in its selector place (`7`, `#7`, or its URL), or undefined when that place
// holds none of those: a compound command, a flag, or nothing. Undefined covers every pin.
function namedPr(words: readonly string[] | undefined): number | undefined {
  if (!isPlainMerge(words)) return undefined
  const selector = words[3] ?? ''
  const named = /^#?(\d+)$/.exec(selector) ?? /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/.exec(selector)
  return named ? Number(named[1]) : undefined
}

// The pins a merge covers: every pin when it names no PR, else the pins of its PR and the unreadable record.
function coveredPins(pins: readonly FreshPin[], words: readonly string[] | undefined): FreshPin[] {
  const selector = namedPr(words)
  return pins.filter(pin => selector === undefined || pin.number === 0 || pin.number === selector)
}

// The values the words give `--match-head-commit`, as two words or with `=`.
function matchHeadValues(words: readonly string[]): string[] {
  return words.flatMap((word, index) => {
    if (word === MATCH_HEAD) return [words[index + 1] ?? '']
    return word.startsWith(`${MATCH_HEAD}=`) ? [word.slice(MATCH_HEAD.length + 1)] : []
  })
}

// Whether a plain merge may run on the pins it covers: every covered tip is a commit id, the merge names each one,
// every value it gives is one of them, and it sets no auto-merge, which runs after the hook has let the merge go.
function namesEveryTip(words: readonly string[] | undefined, covered: readonly FreshPin[]): boolean {
  if (!isPlainMerge(words) || words.includes('--auto')) return false
  const tips = covered.map(pin => pin.tip)
  const values = matchHeadValues(words)
  return (
    tips.every(tip => FULL_ID.test(tip)) &&
    values.length > 0 &&
    values.every(value => tips.includes(value)) &&
    tips.every(tip => values.includes(tip))
  )
}

// The refusal for a merge that covers pins it may not run on yet: the PR it names and its checked tip, and the way out.
function freshMergeRefusal(covered: readonly FreshPin[]): string {
  const pin = covered.find(found => found.number !== 0)
  if (pin === undefined) {
    return 'The record of PRs opened without research could not be read, so run the lookups first.'
  }
  const note = covered.some(found => found.number === 0)
    ? 'The record of PRs opened without research could not be read. '
    : ''
  return (
    `${note}PR #${pin.number} opened without research because it brought nothing new at ${pin.tip}. Merge it with ` +
    `${MATCH_HEAD} ${pin.tip} so GitHub refuses the merge if commits arrived since, or run the lookups first.`
  )
}

/**
 * The refusal for a main-session merge that covers a PR opened without research, or undefined. The merge runs when
 * the first round's lookups are complete, or when it is a plain merge that names each covered tip and sets no
 * auto-merge. A PR GitHub already reports closed is dropped first and holds nothing.
 */
export async function mergeRefusal(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
): Promise<string | undefined> {
  if (agentId !== undefined || mergedNumber(command, isPowerShell) === undefined) return undefined
  const words = plainWords(command, isPowerShell)
  const covered = coveredPins(await readPins($), words)
  const closed = await dropClosedPins($, covered)
  const held = covered.filter(pin => !closed.includes(pin))
  if (held.length === 0 || counted.topics.length >= SOURCES_NEEDED) return undefined
  return namesEveryTip(words, held) ? undefined : freshMergeRefusal(held)
}

/**
 * A merge command ran, and this returns the PR number it names, as `mergedNumber` does. The pins it covers are
 * checked with GitHub after the command, whether it succeeded or not, and a closed one is dropped. A merge that ran
 * on the lookups owes them again once it drops a pin, and drops the record that could not be read, since the lookups
 * paid for that merge.
 */
export async function noteMerged(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
): Promise<number | undefined> {
  const number = mergedNumber(command, isPowerShell)
  if (number === undefined || agentId !== undefined) return number
  const words = plainWords(command, isPowerShell)
  const covered = coveredPins(await readPins($), words)
  const onLookups = !namesEveryTip(words, covered)
  const closed = await dropClosedPins($, covered)
  const unreadable = covered.filter(pin => pin.number === 0)
  if (onLookups && unreadable.length > 0) await removePins($, unreadable)
  if (onLookups && (closed.length > 0 || unreadable.length > 0)) counted.topics = []
  return number
}
