// Workflow runs this session watches when no PR is involved: a run dispatched or rerun from the shell, or the run a
// release starts, found by the ref it runs on. Each poll of the instance that owns the session reads the watched runs
// with gh; a run wakes the session once, when it completes or when the time limit passes with it still running.

import { atom, read, update, type EngineInterface } from 'claude-code'

import type { WorkflowWatch } from '../types'
import { lonePlainWords } from './plain'
import { gh, prOfBranch } from './pr-view'
import { submitWake } from './runs'

// A ref's run created up to this long before the watch began still belongs to it: the clocks of the two differ.
const CLOCK_SLACK_MS = 60_000
// A ref with no run this long after its watch began belongs to a repo with no workflow for that event.
const REF_WAIT_MS = 5 * 60_000
const RUN_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/
const REPO = /^[\w.-]+\/[\w.-]+$/
const DIGITS = /^\d+$/
const RUN_FIELDS = 'status,conclusion,name,jobs,url'
const LIST_FIELDS = 'databaseId,createdAt,workflowName'
// The job conclusions that name a job as failed.
const FAILED_JOBS = new Set(['failure', 'timed_out', 'cancelled'])

const watches = atom({ plugin: 'ci-watch', key: 'workflow-runs' } as const, [])

type RunView = {
  status: string
  conclusion?: string
  name?: string
  url?: string
  jobs?: { name?: string; conclusion?: string }[]
}
type ListedRun = { databaseId: number; createdAt: string; workflowName?: string }

// The entry a poll replaces: a run's id, or a ref's watch until its runs are found.
const keyOf = (watch: WorkflowWatch) => watch.id ?? `ref ${watch.repo} ${watch.ref} ${watch.since}`

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function completedText(id: string, repo: string, name: string, view: RunView): string {
  const conclusion = view.conclusion ?? 'no conclusion'
  const head = `[ci-watch] Run ${id} (${name}) in ${repo}: completed, ${conclusion}. ${view.url ?? ''}`.trimEnd()
  if (conclusion === 'success') return head
  const failed = (view.jobs ?? []).filter(job => FAILED_JOBS.has(job.conclusion ?? ''))
  const named = failed.length > 0 ? ` Failed jobs: ${failed.map(job => job.name ?? 'unnamed').join(', ')}.` : ''
  return `${head}${named} Read \`gh run view ${id} --repo ${repo} --log-failed\` for the logs.`
}

function stuckText(id: string, repo: string, name: string, view: RunView): string {
  return (
    `[ci-watch] Run ${id} (${name}) in ${repo}: still ${view.status} after the time limit; look at why. ` +
    (view.url ?? '')
  ).trimEnd()
}

// The new state of a run once it completes or passes the time limit, or undefined while it runs on or gh cannot say.
async function readRun(
  $: EngineInterface,
  watch: WorkflowWatch,
  id: string,
  now: number,
  timeoutMs: number,
): Promise<WorkflowWatch[] | undefined> {
  const text = await gh($, ['run', 'view', id, '--repo', watch.repo, '--json', RUN_FIELDS]).catch(() => '')
  const view = jsonOf(text) as Partial<RunView> | undefined
  if (typeof view?.status !== 'string') return undefined
  const run = view as RunView
  const name = run.name || watch.label
  if (run.status === 'completed') {
    const wake = completedText(id, watch.repo, name, run)
    return [{ ...watch, label: name, isReported: true, isWakePending: true, text: wake }]
  }
  if (now - watch.since < timeoutMs) return undefined
  const wake = stuckText(id, watch.repo, name, run)
  return [{ ...watch, label: name, isReported: true, isWakePending: true, text: wake }]
}

// The runs a ref's lookup found since the watch began: each becomes a watch of its own. An empty list drops the ref.
async function resolveRef(
  $: EngineInterface,
  watch: WorkflowWatch,
  now: number,
): Promise<WorkflowWatch[] | undefined> {
  const args = ['run', 'list', '--repo', watch.repo, '--branch', watch.ref ?? '', '--json', LIST_FIELDS]
  const listed = jsonOf(await gh($, [...args, '--limit', '20']).catch(() => ''))
  if (!Array.isArray(listed)) return undefined
  const found = (listed as ListedRun[]).filter(run => Date.parse(run.createdAt) >= watch.since - CLOCK_SLACK_MS)
  if (found.length > 0) {
    return found.map(run => ({
      repo: watch.repo,
      id: String(run.databaseId),
      since: watch.since,
      label: run.workflowName ?? `run ${run.databaseId}`,
    }))
  }
  return now - watch.since >= REF_WAIT_MS ? [] : undefined
}

async function resolve(
  $: EngineInterface,
  watch: WorkflowWatch,
  now: number,
  timeoutMs: number,
): Promise<WorkflowWatch[] | undefined> {
  return watch.id === undefined ? resolveRef($, watch, now) : readRun($, watch, watch.id, now, timeoutMs)
}

/** Reads each watched run and resolves each ref; the poll of the instance that owns the session calls it. */
export async function checkWorkflowRuns($: EngineInterface, isTurnRunning: boolean, timeoutMs: number): Promise<void> {
  const now = await $.clock.now()
  const replaced = new Map<string, WorkflowWatch[]>()
  for (const watch of await read($, watches)) {
    if (watch.isReported) continue
    const next = await resolve($, watch, now, timeoutMs)
    if (next !== undefined) replaced.set(keyOf(watch), next)
  }
  if (replaced.size > 0) {
    await update($, watches, list => list.flatMap(watch => replaced.get(keyOf(watch)) ?? [watch]))
  }
  if (!isTurnRunning) await sendWakes($)
}

/** Watches a run by its id from now. */
export async function watchRunId($: EngineInterface, repo: string, id: string): Promise<void> {
  const since = await $.clock.now()
  await update($, watches, list => [...list.filter(watch => watch.id !== id), { repo, id, since, label: `run ${id}` }])
}

async function watchRef($: EngineInterface, repo: string, ref: string): Promise<void> {
  const since = await $.clock.now()
  await update($, watches, list => [...list, { repo, ref, since, label: ref }])
}

/** The `watch` tool's answer for a run: watched, or denied when no repo can be found for it. */
export async function watchRunTool(
  $: EngineInterface,
  input: { run?: unknown; repo?: unknown },
): Promise<{ result: string } | { deny: string }> {
  const id = String(input.run)
  const repo = typeof input.repo === 'string' && input.repo ? input.repo : (await prOfBranch($))?.repo
  if (!DIGITS.test(id) || !repo) return { deny: 'ci-watch needs a run id, and a repo when the branch has no PR.' }
  await watchRunId($, repo, id)
  return { result: `Watching run ${id} in ${repo}; you will be woken once it completes.` }
}

// The repo a command names with --repo or -R; without either flag, the session's PR repo.
async function repoOf($: EngineInterface, words: string[]): Promise<string | undefined> {
  const flag = words.findIndex(word => word === '--repo' || word === '-R')
  if (flag < 0) return (await prOfBranch($))?.repo
  const named = words[flag + 1]
  return named !== undefined && REPO.test(named) ? named : undefined
}

const stdoutOf = (output: unknown) => String((output as { stdout?: unknown } | undefined)?.stdout ?? '')

// The flags of `gh release create` that take the next word as their value.
const RELEASE_VALUE_FLAGS = new Set([
  '--repo',
  '-R',
  '--title',
  '-t',
  '--notes',
  '-n',
  '--notes-file',
  '-F',
  '--target',
  '--discussion-category',
  '--notes-start-tag',
])

// The tag `gh release create` names: its first word that is neither a flag nor a flag's value.
function releaseTag(words: string[]): string | undefined {
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (RELEASE_VALUE_FLAGS.has(word)) i++
    else if (!word.startsWith('-')) return word
  }
  return undefined
}

/** Watches the run a successful shell command dispatches, reruns or releases; a subagent's command watches nothing. */
export async function noteWorkflowStart(
  $: EngineInterface,
  call: { agentId?: string },
  command: string,
  output: unknown,
): Promise<void> {
  if (call.agentId !== undefined) return
  const words = lonePlainWords(command)?.words.map(word => word.text) ?? []
  if (words[0] !== 'gh') return
  const [, group, verb, ...rest] = words
  if (group === 'workflow' && verb === 'run') {
    const url = RUN_URL.exec(stdoutOf(output))
    if (url) await watchRunId($, url[1]!, url[2]!)
  } else if (group === 'run' && verb === 'rerun') {
    const id = rest.find(word => DIGITS.test(word))
    const repo = await repoOf($, rest)
    if (id !== undefined && repo !== undefined) await watchRunId($, repo, id)
  } else if (group === 'release' && verb === 'create') {
    const tag = releaseTag(rest)
    const repo = tag === undefined ? undefined : await repoOf($, rest)
    if (tag !== undefined && repo !== undefined) await watchRef($, repo, tag)
  }
}

// The entries due, taken out of the list in one step so two callers at once never take the same one.
async function takeDue($: EngineInterface): Promise<WorkflowWatch[]> {
  let due: WorkflowWatch[] = []
  await update($, watches, list => {
    due = list.filter(watch => watch.isWakePending)
    return list.filter(watch => !watch.isWakePending)
  })
  return due
}

/** The wake texts due, for the running turn's next tool result. */
export async function takeWorkflowNotes($: EngineInterface): Promise<string[]> {
  return (await takeDue($)).map(watch => watch.text ?? '')
}

async function sendWakes($: EngineInterface): Promise<void> {
  for (const watch of await takeDue($)) {
    submitWake($, watch.text ?? '', (watch.wakeTries ?? 0) + 1, tries => saveDue($, { ...watch, wakeTries: tries }))
  }
}

async function saveDue($: EngineInterface, watch: WorkflowWatch): Promise<void> {
  await update($, watches, list => [...list.filter(other => keyOf(other) !== keyOf(watch)), watch])
}
