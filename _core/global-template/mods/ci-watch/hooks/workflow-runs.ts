// Workflow runs this session watches when no PR is involved: a run dispatched or rerun from the shell, or the run a
// release starts, found by the ref it runs on. Each poll of the instance that owns the session reads the watched runs
// with gh; a run wakes the session once, when it completes or when the time limit passes with it still running.

import { atom, read, update, type EngineInterface } from 'claude-code'

import type { WorkflowWatch } from '../types'
import { lonePlainWords } from './plain'
import { gh } from './pr-view'
import { submitWake } from './runs'
import { ensureDir, statePath } from './store'

// A ref's run created up to this long before the watch began still belongs to it: the clocks of the two differ.
const CLOCK_SLACK_MS = 60_000
// A ref with no run this long after its watch began belongs to a repo with no workflow for that event, or to a
// lookup gh keeps refusing.
const REF_WAIT_MS = 5 * 60_000
// A run gh cannot read past the time limit is read this long more, from the first read that failed: a computer
// back from sleep polls before its network is up.
const READ_GRACE_MS = 10 * 60_000
const RUN_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/
const REPO = /^[\w.-]+\/[\w.-]+$/
const DIGITS = /^\d+$/
const RUN_FIELDS = 'status,conclusion,name,jobs,url,attempt,startedAt'
const LIST_FIELDS = 'databaseId,createdAt,workflowName'
// The job conclusions that name a job as failed.
const FAILED_JOBS = new Set(['failure', 'timed_out', 'cancelled'])

const watches = atom({ plugin: 'ci-watch', key: 'workflow-runs' } as const, [])

// Each watch as the run watches' file shows it to other mods: open, and when it was polled.
const forPeers = (watch: WorkflowWatch) => ({
  startedAt: watch.since,
  ...(watch.polledAt === undefined ? {} : { polledAt: watch.polledAt, pollMs: watch.pollMs }),
  ...(watch.isWakePending ? { wakePending: true } : {}),
})

// The run watches' file of session `id`, beside its state file, or of the session now when `id` is unset.
async function runsPath($: EngineInterface, id?: string): Promise<string> {
  const path = (await statePath($)).replace(/\.json$/, '.runs.json')
  return id === undefined ? path : path.replace(/[^/]+\.runs\.json$/, `${id}.runs.json`)
}

// Changes the run watches, then rewrites their file (`<session>.runs.json`): each watch whole, under the fields
// other mods read. This module is that file's one writer and every change goes through here, so the file
// always holds what memory holds, and a restart restores it.
async function change($: EngineInterface, edit: (list: WorkflowWatch[]) => WorkflowWatch[]): Promise<void> {
  await update($, watches, edit)
  try {
    const path = await runsPath($)
    await ensureDir($, path.slice(0, path.lastIndexOf('/')))
    const entries = (await read($, watches)).map(watch => ({ ...forPeers(watch), watch }))
    await $.fs.write(path, JSON.stringify({ workflowRuns: entries }))
  } catch {
    // The atom stays the truth, and the next change writes the file again.
  }
}

function savedWatches(text: string): WorkflowWatch[] | undefined {
  const saved = jsonOf(text) as { workflowRuns?: { watch?: Partial<WorkflowWatch> }[] } | undefined
  if (!Array.isArray(saved?.workflowRuns)) return undefined
  return saved.workflowRuns
    .map(entry => entry?.watch)
    .filter((w): w is WorkflowWatch => typeof w?.repo === 'string' && typeof w.since === 'number')
}

/**
 * Joins the run watches saved for this session to memory's, so a watch outlives a restart or a reload, and a
 * resumed session keeps the ones its earlier process started. With no file for this session, the one of
 * `standInId` (the session a /clear ended) stands in. A watch already in memory is kept as memory has it.
 */
export async function restoreWorkflowWatches($: EngineInterface, standInId?: string): Promise<void> {
  const readAt = async (id?: string) => $.fs.read(await runsPath($, id)).then(String, () => undefined)
  const own = await readAt()
  const text = own ?? (standInId === undefined ? undefined : await readAt(standInId))
  const saved = text === undefined ? undefined : savedWatches(text)
  if (!saved || saved.length === 0) return
  await change($, list => {
    const known = new Set(list.map(keyOf))
    return [...list, ...saved.filter(w => !known.has(keyOf(w)))]
  })
}

type RunView = {
  status: string
  conclusion?: string
  name?: string
  url?: string
  attempt?: number
  startedAt?: string
  jobs?: { name?: string; conclusion?: string }[]
}
type ListedRun = { databaseId: number; createdAt: string; workflowName?: string }

// The entry a poll replaces, with its start: a watch started again for the same run is another entry, so a
// result read from the earlier one is dropped instead of laid over it.
const keyOf = (watch: WorkflowWatch) =>
  watch.id === undefined ? `ref ${watch.repo} ${watch.ref} ${watch.since}` : `run ${watch.id} ${watch.since}`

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

function stuckText(id: string, repo: string, name: string, run: RunView, isPrevious: boolean): string {
  const state = isPrevious ? 'its new attempt had not started' : `still ${run.status}`
  const head = `[ci-watch] Run ${id} (${name}) in ${repo}: ${state} after the time limit; look at why.`
  return `${head} ${run.url ?? ''}`.trimEnd()
}

function unreadText(id: string, repo: string, name: string, lastStatus: string | undefined): string {
  if (lastStatus === undefined) {
    return `[ci-watch] Run ${id} in ${repo}: gh could not read it until the time limit; check the id and the repo.`
  }
  return (
    `[ci-watch] Run ${id} (${name}) in ${repo}: gh could not read it past the time limit; it last read as ` +
    `${lastStatus}. Read \`gh run view ${id} --repo ${repo}\` for where it stands.`
  )
}

async function viewRun($: EngineInterface, repo: string, id: string): Promise<RunView | undefined> {
  const text = await gh($, ['run', 'view', id, '--repo', repo, '--json', RUN_FIELDS]).catch(() => '')
  const view = jsonOf(text) as Partial<RunView> | undefined
  return typeof view?.status === 'string' ? (view as RunView) : undefined
}

// The attempt a rerun replaces, from a read after the command when the read before it failed: a running attempt
// is the new one, and so is a completed one that started after the watch.
function replacedAttempt(run: RunView, since: number): number {
  const isNew = run.status !== 'completed' || Date.parse(run.startedAt ?? '') >= since - CLOCK_SLACK_MS
  return (run.attempt ?? 1) - (isNew ? 1 : 0)
}

const isPreviousAttempt = (watch: WorkflowWatch, run: RunView) =>
  watch.previousAttempt !== undefined && (run.attempt ?? 1) <= watch.previousAttempt

// The watch with what a read showed: the run's name and status, and for a rerun not read before, the attempt it
// replaces.
function withRead(watch: WorkflowWatch, run: RunView): WorkflowWatch {
  const previousAttempt =
    watch.isRerun === true ? (watch.previousAttempt ?? replacedAttempt(run, watch.since)) : undefined
  const read = { ...watch, label: run.name || watch.label, lastStatus: run.status }
  return previousAttempt === undefined ? read : { ...read, previousAttempt }
}

// The new state of a run once it completes or passes the time limit, the watch with a new read while it runs on,
// or undefined when nothing changed.
async function readRun(
  $: EngineInterface,
  watch: WorkflowWatch,
  id: string,
  now: number,
  timeoutMs: number,
): Promise<WorkflowWatch[] | undefined> {
  const run = await viewRun($, watch.repo, id)
  const name = run?.name || watch.label
  const reported = (text: string) => [{ ...watch, label: name, isReported: true, isWakePending: true, text }]
  if (run === undefined) {
    if (now - watch.since < timeoutMs) return undefined
    if (watch.unreadSince === undefined) return [{ ...watch, unreadSince: now }]
    if (now - watch.unreadSince < READ_GRACE_MS) return undefined
    return reported(unreadText(id, watch.repo, name, watch.lastStatus))
  }
  const read = withRead(watch, run)
  const isPrevious = isPreviousAttempt(read, run)
  if (run.status === 'completed' && !isPrevious) return reported(completedText(id, watch.repo, name, run))
  if (now - watch.since >= timeoutMs) return reported(stuckText(id, watch.repo, name, run, isPrevious))
  const isSame =
    read.label === watch.label &&
    read.lastStatus === watch.lastStatus &&
    read.previousAttempt === watch.previousAttempt
  return isSame ? undefined : [read]
}

// The runs a ref's lookup found since the watch began, each a watch of its own, beside the ref itself until its
// wait ends: a release's workflows start apart, so a later poll can find one more.
async function resolveRef(
  $: EngineInterface,
  watch: WorkflowWatch,
  now: number,
): Promise<WorkflowWatch[] | undefined> {
  const args = ['run', 'list', '--repo', watch.repo, '--branch', watch.ref ?? '', '--json', LIST_FIELDS]
  const listed = jsonOf(await gh($, [...args, '--limit', '20']).catch(() => ''))
  const isWaiting = now - watch.since < REF_WAIT_MS
  if (!Array.isArray(listed)) return isWaiting ? undefined : []
  const before = new Set(watch.found ?? [])
  const fresh = (listed as ListedRun[]).filter(
    run => Date.parse(run.createdAt) >= watch.since - CLOCK_SLACK_MS && !before.has(String(run.databaseId)),
  )
  const runs = fresh.map(run => ({
    repo: watch.repo,
    id: String(run.databaseId),
    since: watch.since,
    label: run.workflowName ?? `run ${run.databaseId}`,
  }))
  const ref = { ...watch, found: [...before, ...runs.map(run => run.id)] }
  return [...runs, ...(isWaiting ? [ref] : [])]
}

async function resolve(
  $: EngineInterface,
  watch: WorkflowWatch,
  now: number,
  timeoutMs: number,
): Promise<WorkflowWatch[] | undefined> {
  return watch.id === undefined ? resolveRef($, watch, now) : readRun($, watch, watch.id, now, timeoutMs)
}

/**
 * Reads each watched run and resolves each ref; the poll of the instance that owns the session calls it.
 */
export async function checkWorkflowRuns(
  $: EngineInterface,
  isTurnRunning: () => boolean,
  timeoutMs: number,
  pollMs: number,
): Promise<void> {
  const now = await $.clock.now()
  const listed = await read($, watches)
  const replaced = new Map<string, WorkflowWatch[]>()
  for (const watch of listed) {
    if (watch.isReported) continue
    const next = await resolve($, watch, now, timeoutMs)
    if (next !== undefined) replaced.set(keyOf(watch), next)
  }
  const stamp = (watch: WorkflowWatch) => (watch.isReported ? watch : { ...watch, polledAt: now, pollMs })
  if (listed.length > 0) await change($, list => replaceIn(list, replaced).map(stamp))
  if (!isTurnRunning()) await sendWakes($)
}

// Each replacement in its entry's place, and a run already listed never added again: a ref finds its runs on
// every poll, and the model may watch one of them by its id too.
function replaceIn(list: WorkflowWatch[], replaced: Map<string, WorkflowWatch[]>): WorkflowWatch[] {
  const listed = new Set(list.flatMap(watch => (watch.id === undefined ? [] : [watch.id])))
  const isNew = (next: WorkflowWatch, watch: WorkflowWatch) => {
    if (keyOf(next) === keyOf(watch) || next.id === undefined) return true
    if (listed.has(next.id)) return false
    listed.add(next.id)
    return true
  }
  return list.flatMap(watch => (replaced.get(keyOf(watch)) ?? [watch]).filter(next => isNew(next, watch)))
}

// A rerun's watch with the attempt it replaces: the one read before the command ran, else one read now.
async function rerunWatch($: EngineInterface, watch: WorkflowWatch, before?: number): Promise<WorkflowWatch> {
  if (before !== undefined) return { ...watch, previousAttempt: before }
  const run = await viewRun($, watch.repo, watch.id ?? '')
  return run === undefined ? watch : withRead(watch, run)
}

/**
 * Watches a run by its id from now. A rerun reports only an attempt after the one it replaces: `before`, read
 * before the command ran, when that read worked.
 */
export async function watchRunId(
  $: EngineInterface,
  repo: string,
  id: string,
  rerun?: { before?: number },
): Promise<void> {
  const since = await $.clock.now()
  const plain: WorkflowWatch = { repo, id, since, label: `run ${id}` }
  const watch = rerun ? await rerunWatch($, { ...plain, isRerun: true }, rerun.before) : plain
  await change($, list => [...list.filter(other => other.id !== id), watch])
}

/** Stops every run and ref this session watches. */
export async function stopWorkflowWatches($: EngineInterface): Promise<void> {
  await change($, () => [])
}

/** One line per run or ref this session watches and has not reported yet. */
export async function workflowWatchLines($: EngineInterface): Promise<string[]> {
  const open = (await read($, watches)).filter(watch => !watch.isReported)
  const what = (watch: WorkflowWatch) =>
    watch.id === undefined ? `Runs of ${watch.ref}` : `Run ${watch.id} (${watch.label})`
  return open.map(watch => `${what(watch)} (${watch.repo})`)
}

async function watchRef($: EngineInterface, repo: string, ref: string): Promise<void> {
  const since = await $.clock.now()
  await change($, list => [...list, { repo, ref, since, label: ref }])
}

/** The `watch` tool's answer for a run: watched, or denied when no repo can be found for it. */
export async function watchRunTool(
  $: EngineInterface,
  input: { run?: unknown; repo?: unknown },
): Promise<{ result: string } | { deny: string }> {
  const id = String(input.run)
  const repo = typeof input.repo === 'string' && input.repo ? input.repo : await repoHere($)
  if (!DIGITS.test(id) || !repo) return { deny: 'ci-watch needs a run id, and a repo when the checkout names none.' }
  await watchRunId($, repo, id)
  return { result: `Watching run ${id} in ${repo}; you will be woken once it completes.` }
}

// The repo gh itself picks in `folder` (the session's when unset): the one its git remotes name.
async function repoHere($: EngineInterface, folder?: string): Promise<string | undefined> {
  const args = ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']
  const named = await gh($, args, folder).catch(() => '')
  return REPO.test(named) ? named : undefined
}

// The value a command gives `--repo` or `-R`, in any of the forms gh reads; undefined without the flag.
function repoFlag(words: string[]): string | undefined {
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === '--repo' || word === '-R') return words[i + 1] ?? ''
    if (word.startsWith('--repo=')) return word.slice('--repo='.length)
    if (word.startsWith('-R')) return word.slice(2)
  }
  return undefined
}

// The repo a command names with its repo flag; without one, the repo gh picks in the folder the command ran in.
async function repoOf($: EngineInterface, words: string[], folder?: string): Promise<string | undefined> {
  const named = repoFlag(words)
  if (named === undefined) return repoHere($, folder)
  return REPO.test(named) ? named : undefined
}

const stdoutOf = (output: unknown) => String((output as { stdout?: unknown } | undefined)?.stdout ?? '')

// The flags of `gh release create` that take the next word as their value.
const RELEASE_VALUE_FLAGS = new Set([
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
    if (RELEASE_VALUE_FLAGS.has(word) || word === '--repo' || word === '-R') i++
    else if (!word.startsWith('-')) return word
  }
  return undefined
}

// A main-session command's words when it is one plain `gh` step, with the folder it runs in.
function ghWordsOf(call: { agentId?: string }, command: string): { words: string[]; folder?: string } | undefined {
  const plain = call.agentId === undefined ? lonePlainWords(command) : undefined
  const words = plain?.words.map(word => word.text) ?? []
  return words[0] === 'gh' ? { words, folder: plain?.folder } : undefined
}

// The run and repo a `gh run rerun` names; `--job <id>` names a job, not the run, so its id is skipped.
async function rerunOf($: EngineInterface, gh: { words: string[]; folder?: string }) {
  const [, group, verb, ...rest] = gh.words
  if (group !== 'run' || verb !== 'rerun') return undefined
  const id = rest.find((word, i) => DIGITS.test(word) && rest[i - 1] !== '--job' && rest[i - 1] !== '-j')
  const repo = id === undefined ? undefined : await repoOf($, rest, gh.folder)
  return id !== undefined && repo !== undefined ? { id, repo } : undefined
}

/**
 * Reads, before a shell command runs, what watching its run needs from before it: for a rerun, the attempt it
 * replaces. The answer watches the run a successful command dispatches, reruns or releases; a subagent's
 * command watches nothing.
 */
export async function beforeWorkflowStart(
  $: EngineInterface,
  call: { agentId?: string },
  command: string,
): Promise<(output: unknown) => Promise<void>> {
  const gh = ghWordsOf(call, command)
  const rerun = gh && (await rerunOf($, gh))
  if (rerun) {
    const run = await viewRun($, rerun.repo, rerun.id)
    const before = run === undefined ? undefined : (run.attempt ?? 1)
    return () => watchRunId($, rerun.repo, rerun.id, { before })
  }
  return output => (gh ? noteWorkflowStart($, gh, output) : Promise.resolve())
}

// Watches the run a dispatch prints, or the runs a release starts.
async function noteWorkflowStart(
  $: EngineInterface,
  gh: { words: string[]; folder?: string },
  output: unknown,
): Promise<void> {
  const [, group, verb, ...rest] = gh.words
  if (group === 'workflow' && verb === 'run') {
    const url = RUN_URL.exec(stdoutOf(output))
    if (url) await watchRunId($, url[1]!, url[2]!)
  } else if (group === 'release' && verb === 'create') {
    const tag = releaseTag(rest)
    const repo = tag === undefined ? undefined : await repoOf($, rest, gh.folder)
    if (tag !== undefined && repo !== undefined) await watchRef($, repo, tag)
  }
}

// The entries due, taken out of the list in one step so two callers at once never take the same one.
async function takeDue($: EngineInterface): Promise<WorkflowWatch[]> {
  let due: WorkflowWatch[] = []
  await change($, list => {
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
  await change($, list => [...list.filter(other => keyOf(other) !== keyOf(watch)), watch])
}
