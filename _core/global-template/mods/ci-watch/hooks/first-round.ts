// A PR opens only after its first round's research: the distinct web lookups the main session ran since it last
// opened one or pushed new work to one. A PR that brings nothing new opens without them when its command names its
// repo and head (see nothing-new.ts). When it also names its base, so does one that changes only files the review
// gate passes without a review (see docs-only.ts), and a Bindwright update's files its exemptions cover (see
// update-pr.ts). A push that changes an open PR's own work waits for them too (see later-push.ts).
// `counted`, `passed` and `changing` live in memory, so losing them fails closed: a restarted session researches
// again.

import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import { isSessionFolder } from './branch'
import { isPrCreate, isPush } from './command'
import { changesOnlyDocs } from './docs-only'
import { prsChangedBy } from './later-push'
import { bringsNothingNew } from './nothing-new'
import { lonePlainWords, plainPushNames } from './plain'
import { laterPushText, prCreateRefusal, SOURCES_NEEDED, withTopic } from './rounds'
import { type Kept, pathsKeepingResearch } from './update-pr'

const counted = { topics: [] as string[] }
// One entry per opening whose check passed, its command, until that opening's run is noted: it keeps the lookups.
// Each call holds its own entry, so openings in flight together never take each other's.
const passed: string[] = []

// Takes one entry for `command` off `entries`, and says whether there was one.
function takeEntry(entries: string[], command: string): boolean {
  const at = entries.indexOf(command)
  if (at >= 0) entries.splice(at, 1)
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

// The `--base` a `gh pr create` names as two words, once, or undefined; any other spelling counts as no.
function namedBase(words: readonly string[]): string | undefined {
  if (words.some(word => word.startsWith('--base=') || (/^-[^-]/.test(word) && word.includes('B')))) return undefined
  const bases = words.flatMap((word, index) => (word === '--base' ? [words[index + 1] ?? ''] : []))
  const base = bases[0] ?? ''
  return bases.length === 1 && base !== '' && !base.startsWith('-') ? base : undefined
}

const NOTHING_KEPT: Kept = { paths: [], isBehind: false }

// What keeps a PR's research: nothing when it brings nothing new or changes only files the review gate passes
// without a review, else what its exemptions leave of a Bindwright update. Undefined when none applies.
async function pathsKeeping($: EngineInterface, words: readonly string[]): Promise<Kept | undefined> {
  const named = namedRepoAndHead(words)
  if (named === undefined) return undefined
  if (await bringsNothingNew($, named.repo, named.head)) return NOTHING_KEPT
  const base = namedBase(words)
  if (base === undefined) return undefined
  if (await changesOnlyDocs($, named.repo, base, named.head)) return NOTHING_KEPT
  return await pathsKeepingResearch($, named.repo, base, named.head)
}

// Shown paths at most, so a long list stays readable.
const MAX_SHOWN = 5

// Why the rest of an update kept its research: the files it changes past what its exemption covers.
function keptText(paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_SHOWN).map(path => `\`${path}\``).join(', ')
  const more = paths.length > MAX_SHOWN ? ` and ${paths.length - MAX_SHOWN} more` : ''
  return ` This PR lands the rest of a Bindwright update, but these files keep the research, since its base's bind ` +
    `record does not name them, they are not a Markdown doc or the bind's answers or owned list edited in place, ` +
    `and their change is more than a workflow pin this PR swaps: ${shown}${more}.`
}

// The refusal for a PR that an exemption covers but for its branch, which lacks its base's newest commits.
function behindText(words: readonly string[]): string {
  const [head, base] = [namedRepoAndHead(words)?.head, namedBase(words)]
  return `This PR lands only what a Bindwright update wrote, so it needs no research, but its branch \`${head}\` is ` +
    `behind \`${base}\`. Merge \`${base}\` into it, push it, then open the PR with the same command.`
}

// The words after `gh pr create` when the command is exactly one such step in the session's folder, or undefined.
// Only a first `cd` into that folder may come before it; any other step, and the PowerShell tool, whose folder
// may differ, keep the research.
async function plainCreateWords($: EngineInterface, command: string, isPowerShell: boolean) {
  const plain = isPowerShell ? null : lonePlainWords(command)
  if (plain?.folder !== undefined && !(await isSessionFolder($, plain.folder))) return undefined
  const [gh, pr, create, ...rest] = plain?.words ?? []
  const isCreate = gh?.text === 'gh' && pr?.text === 'pr' && create?.text === 'create'
  return isCreate ? rest.map(word => word.text) : undefined
}

/**
 * The refusal for a main-session `gh pr create` that comes before its research, or undefined. A command that
 * names its repo and head, for a branch that brings nothing new, opens without the research, as does one that also
 * names its base, for a PR of only files the review gate skips or a Bindwright update the exemptions in update-pr.ts
 * cover.
 */
export async function openingRefusal(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
): Promise<string | undefined> {
  if (!isOpening(agentId, command, isPowerShell)) return undefined
  const words = await plainCreateWords($, command, isPowerShell)
  const kept = await pathsKeeping($, words ?? [])
  const isCovered = kept?.paths.length === 0
  if (isCovered && !kept.isBehind) {
    passed.push(command)
    return undefined
  }
  // An entry an earlier run of the same command left, refused before it ran, must not count for this one.
  while (takeEntry(passed, command));
  if (counted.topics.length >= SOURCES_NEEDED) return undefined
  if (isCovered) return behindText(words ?? [])
  const why = kept === undefined ? '' : keptText(kept.paths)
  return prCreateRefusal(counted.topics) + why + (words === undefined && command.includes('--head') ? NOT_PLAIN : '')
}

// What a command that names its head must look like for the exemptions to be checked at all.
const NOT_PLAIN =
  ' This command was not checked for any exemption. They are checked only for a command on the Bash tool ' +
  'that starts with `gh pr create`, or with only a `cd <absolute path> &&` into the folder the shell is in ' +
  'already before it, and holds nothing but words, each either bare, of ASCII letters, digits and ' +
  '`_ . / : = -`, or one whole quoted word of printable ASCII, with no `$`, no backtick and no backslash ' +
  'before `$`, a backtick, `"` or `\\` inside double quotes.'

// One entry per main-session push the check found changing a PR's own work, its command, until that push's run is
// noted: a clean run spends the lookups. An entry a run left behind, as one whose hook threw, only spends them
// early on a later run of the same command, never keeps them.
const changing: string[] = []

/**
 * The refusal for a main-session push that changes the own work of an open PR in `watches` before research, or
 * undefined. The lookups count since the last PR opened or the last push that changed one; a push that leaves
 * every PR's work as it was, such as a merge of the base, needs none.
 */
export async function laterPushRefusal(
  $: EngineInterface,
  agentId: unknown,
  command: string,
  isPowerShell: boolean,
  watches: readonly Watch[],
): Promise<string | undefined> {
  if (agentId !== undefined || !isPush(command, isPowerShell)) return undefined
  const changed = await prsChangedBy($, watches, command, isPowerShell)
  if (changed.length === 0) return undefined
  if (counted.topics.length >= SOURCES_NEEDED) {
    changing.push(command)
    return undefined
  }
  return laterPushText(changed, counted.topics, !isPowerShell && plainPushNames(command) !== null)
}

/** A main-session push ran, cleanly when `isClean`: one that changed a PR's own work spends the lookups. */
export function notePushed(agentId: unknown, command: string, isClean: boolean): void {
  if (agentId === undefined && takeEntry(changing, command) && isClean) counted.topics = []
}

/**
 * A main-session `gh pr create` ran, and `hasPrUrl` says it printed a new PR's address, so a PR opened: the next
 * one waits for research of its own, unless this one opened without research. `--help`, `--dry-run` and other runs
 * that open none print no address.
 */
export function noteOpened(agentId: unknown, command: string, isPowerShell: boolean, hasPrUrl: boolean): void {
  if (!isOpening(agentId, command, isPowerShell)) return
  const isExempt = takeEntry(passed, command)
  if (hasPrUrl && !isExempt) counted.topics = []
}
