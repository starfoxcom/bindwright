import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { RunnerState, RunnerView } from '../types'
import { parseAdd, withRunner } from './add'
import { soonestRun } from './cron'
import { countActiveRuns, decideDemand, isCheckDue, isHeldOff, newerDemand, newerPress } from './demand'
import type { Demand, DemandRecord, HoldRecord } from './demand'
import type { DiskRecord } from './disk'
import {
  diskText,
  dueReads,
  isOptionalWsl,
  isSparseFile,
  newerRecord,
  parseStat,
  parseUsedBytes,
  readRecord,
  rollWeek,
  shownGrowth,
} from './disk'
import { orderRunners, parseRunners } from './names'
import { RUNNERS } from './rules'
import type { Runner } from './rules'
import { givenDir, applyFile, register as settings, SETTINGS_PANE } from './settings'

// The machine's local CI runners in one row above the prompt: on or off, each runner's state,
// queued runs and the next scheduled run, with Start and Stop. Every value is read in a timer,
// never while drawing; the row only shows the last reading. A set marked `onDemand` also starts and
// stops by itself after a reading, as demand.ts decides.

const HOUR_MS = 60 * 60_000
// GitHub reports a freshly started runner offline for about a minute: no warning before this.
const START_GRACE_MS = 2 * 60_000
// The hooks run in a sandbox with no time zone of its own (its clock reads UTC), so the host's UTC
// offset is read through node at start and every hour, as shared-pc and usage-guard do.
const READ_ZONE = ['node', '-e', 'console.log(new Date().getTimezoneOffset())']
const STAT_SCRIPT = 'const s = require("fs").statSync(process.argv[1]); console.log(s.size, s.blocks * 512)'
type DiskFields = Pick<RunnerView, 'diskBytes' | 'usedBytes' | 'isSparse' | 'grewBytes'>
const view = atom({ plugin: 'runners', key: 'view' } as const, null)
const live = {
  checkMs: 60_000,
  /** The module's one start (the list, then the timers), awaited by every hook that needs it. */
  started: undefined as Promise<void> | undefined,
  /** The timers run: some runner was listed. */
  isArmed: false,
  isWindows: false,
  /** Minutes behind UTC, as getTimezoneOffset gives it; null until read. */
  zoneOffset: null as number | null,
  schedules: new Map<string, { at: number; texts: string[] }>(),
  /** This session's last disk record per store key, for when the shared store fails. */
  disks: new Map<string, DiskRecord>(),
  /** The same for each on-demand set's record. */
  demands: new Map<string, DemandRecord>(),
  /** This session's presses on an on-demand set's row that no read has found in the shared store yet. */
  pendingPresses: new Map<string, HoldRecord>(),
  /** rules.ts, then the machine's own list file: read once at start. */
  runners: [...RUNNERS] as Runner[],
  isChecking: false,
  isRecheck: false,
}

// A per-machine list beside the shipped rules.ts, so a template update never overwrites it: a JSON
// array of the same entries in mods-data/runners/runners.json. A missing or unreadable file adds none.
async function listPath($: Engine): Promise<string> {
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  return `${configured ?? `${home}/.claude`}/mods-data/runners/runners.json`.replace(/\\/g, '/')
}

async function readList($: Engine): Promise<Runner[]> {
  try {
    const listed: unknown = JSON.parse(String(await $.fs.read(await listPath($))))
    return Array.isArray(listed) ? listed.filter(isRunner) : []
  } catch {
    return []
  }
}

function isRunner(entry: unknown): entry is Runner {
  const r = entry as Runner
  return (
    typeof r?.label === 'string' &&
    Array.isArray(r.processes) &&
    r.processes.every(n => typeof n === 'string') &&
    isOptionalWsl(r.wsl)
  )
}

/** Every repo an entry serves: its `repo`, one name or a list, each once. GitHub reads repo names
 * case-insensitively, so `me/X` and `me/x` are one repo; the first spelling is kept. */
export function reposOf(runner: Pick<Runner, 'repo'>): string[] {
  const repo: unknown = runner.repo
  const names = (Array.isArray(repo) ? repo : [repo])
    .filter((name): name is string => typeof name === 'string' && name !== '')
  return names.filter((name, i) => names.findIndex(n => n.toLowerCase() === name.toLowerCase()) === i)
}

/** A repo's name without its owner, as the row shows it. */
const projectOf = (repo: string): string => repo.slice(repo.indexOf('/') + 1)

/** A count across repos (undefined: that repo's read failed), unknown when any read failed: a partial sum
 * would read as the whole. */
export const sumOf = (values: (number | undefined)[]): number | undefined =>
  values.includes(undefined) ? undefined : values.reduce<number>((a, v) => a + (v ?? 0), 0)

/** A count across repos that is at least the true one: with a read failed, what the other repos reported still
 * stands, and only none reported leaves it unknown. */
export function knownSumOf(values: (number | undefined)[]): number | undefined {
  const known = values.reduce<number>((a, v) => a + (v ?? 0), 0)
  return known > 0 || !values.includes(undefined) ? known : undefined
}

async function run($: Engine, argv: string[]): Promise<string | null> {
  const r = await $.process.run(argv, { timeoutMs: 30_000 }).catch(() => null)
  return r && r.exitCode === 0 ? r.stdout : null
}

// Whether `tasklist /NH /FO CSV` lists the process, by its whole image name with or without `.exe`:
// `vmmem` is not `vmmemWSL`.
export function isListed(tasklist: string, name: string): boolean {
  const wanted = name.toLowerCase()
  return tasklist.split(/\r?\n/).some(line => {
    const image = (line.split('","')[0] ?? '').replace(/^"/, '').toLowerCase()
    return image === wanted || image === `${wanted}.exe`
  })
}

// `pgrep -f` reads every command line, so a second check running at the same moment would match the
// first one's own pattern. A bracketed first letter still matches the runner but not the pattern.
export function pgrepPattern(name: string): string {
  return `[${name[0]}]${name.slice(1)}`
}

async function isUp($: Engine, runner: Runner): Promise<boolean> {
  if (live.isWindows) {
    const list = (await run($, ['tasklist', '/NH', '/FO', 'CSV'])) ?? ''
    return runner.processes.every(name => isListed(list, name))
  }
  for (const name of runner.processes) {
    if ((await run($, ['pgrep', '-f', pgrepPattern(name)])) === null) return false
  }
  return true
}

// A repo's runners across its pages; null when the read fails or its output does not parse.
async function listRunners($: Engine, repo: string): Promise<RunnerState[] | null> {
  const jq = '.runners[] | [.name, .status, .busy] | @tsv'
  const path = `repos/${repo}/actions/runners?per_page=100`
  const out = await run($, ['gh', 'api', '--paginate', path, '--jq', jq])
  return out === null ? null : parseRunners(out)
}

const onlineCountOf = (list: RunnerState[] | null): number | undefined =>
  list?.filter(runner => runner.state !== 'offline').length

const busyCountOf = (list: RunnerState[] | null): number | undefined =>
  list?.filter(runner => runner.state === 'busy').length

// Counted from the newest 100, not from the API's total, which also holds runs GitHub left in that state for
// good. Each goes by when it last started, since a re-run keeps the day it was created.
function countRuns($: Engine, repos: string[], status: string, now: number): Promise<(number | undefined)[]> {
  const counts = repos.map(async repo => {
    const path = `repos/${repo}/actions/runs?status=${status}&per_page=100`
    const times = await run($, ['gh', 'api', path, '--jq', '.workflow_runs[] | .run_started_at // .created_at'])
    return times === null ? undefined : countActiveRuns(times, now)
  })
  return Promise.all(counts)
}

// The default branch's workflow files, read once an hour: cron runs that branch's copies. A failed
// read is not kept, so a network or rate-limit hiccup is retried on the next check instead of hiding
// the schedule for an hour.
async function workflowTexts($: Engine, repo: string, now: number): Promise<string[]> {
  const cached = live.schedules.get(repo)
  if (cached && now - cached.at < HOUR_MS) return cached.texts
  const branchArgv = ['gh', 'repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']
  const branch = (await run($, branchArgv))?.trim()
  if (!branch) return cached?.texts ?? []
  const folder = `repos/${repo}/contents/.github/workflows`
  const names = await run($, ['gh', 'api', `${folder}?ref=${branch}`, '--jq', '.[].name'])
  if (names === null) return cached?.texts ?? []
  const texts: string[] = []
  for (const name of names.split('\n').filter(n => /\.ya?ml$/.test(n))) {
    const raw = ['gh', 'api', '-H', 'Accept: application/vnd.github.raw']
    const text = await run($, [...raw, `${folder}/${name}?ref=${branch}`])
    if (text === null) return cached?.texts ?? []
    texts.push(text)
  }
  live.schedules.set(repo, { at: now, texts })
  return texts
}

// The figures are read when dueReads says so and kept in the mod store, which every session shares. The file
// size comes from node, which leaves the distro stopped; df boots it, so the data inside is read only while
// the processes of a set on the disk run. A failed read keeps that figure's older value and time, so the next
// check retries it; a start or stop is recorded only once its reads succeed, so its reads are retried too.
async function readDisk($: Engine, runner: Runner, isOn: boolean, now: number): Promise<DiskFields> {
  if (!runner.wsl) return {}
  const key = `disk:${diskKeyOf(runner)}`
  const last = await loadRecord($, key)
  const due = dueReads(last, isOn, now)
  const next: DiskRecord = { ...last }
  let isSettled = true
  if (due.size) {
    const stat = parseStat((await run($, ['node', '-e', STAT_SCRIPT, runner.wsl.disk])) ?? '')
    if (stat) Object.assign(next, { sizeAt: now, diskBytes: stat.allocated, isSparse: isSparseFile(stat) })
    else isSettled = false
  }
  if (due.used) {
    const df = ['wsl.exe', '-d', runner.wsl.distro, '--exec', 'df', '-B1', '--output=used', '/']
    const used = parseUsedBytes((await run($, df)) ?? '')
    if (used !== null) {
      Object.assign(next, { usedAt: now, usedBytes: used }, rollWeek(next, used, now))
    } else isSettled = false
  }
  if (isSettled) next.isOn = isOn
  if (due.size || due.used || last.isOn !== next.isOn) await saveRecord($, key, next)
  return {
    diskBytes: next.diskBytes,
    usedBytes: next.usedBytes,
    isSparse: next.isSparse,
    grewBytes: shownGrowth(next, now),
  }
}

// The newer of the store's record and this session's own, so a store that cannot be read, holds none, or
// cannot be written slows nothing down: the reads keep their cadence within the session.
async function loadRecord($: Engine, key: string): Promise<DiskRecord> {
  const stored = await $.store.get(key).catch(() => undefined)
  return newerRecord(readRecord(stored), live.disks.get(key))
}

async function saveRecord($: Engine, key: string, record: DiskRecord): Promise<void> {
  live.disks.set(key, record)
  await $.store.set(key, record).catch(() => undefined)
}

// Sets naming one disk file share its row: the last of them reads and shows it, the others show no disk.
type DiskShare = 'alone' | 'shared' | 'hidden'
const diskKeyOf = (runner: Runner): string | undefined => runner.wsl?.disk.replace(/\\/g, '/').toLowerCase()

function diskShareOf(runners: Runner[], index: number): DiskShare {
  const keys = runners.map(diskKeyOf)
  const key = keys[index]
  if (key === undefined) return 'alone'
  if (keys.indexOf(key, index + 1) !== -1) return 'hidden'
  return keys.indexOf(key) === index ? 'alone' : 'shared'
}

/** What GitHub's runner lists, one per repo and null where the read failed, say about the set as a whole.
 * One runner online is enough, whatever the other lists say. */
export function gitHubAnswer(lists: (RunnerState[] | null)[]): RunnerView['gitHub'] {
  if (lists.some(list => (onlineCountOf(list) ?? 0) > 0)) return 'online'
  if (lists.every(list => list?.length === 0)) return undefined
  return lists.every(list => list !== null && list.length > 0) ? 'offline' : 'unsure'
}

// The row's isOn is whether the set's processes run here; mergeReading settles it with GitHub's answer.
async function readRunner($: Engine, runner: Runner, isProcessUp: boolean, now: number): Promise<RunnerView> {
  const row: RunnerView = { label: runner.label, isOn: isProcessUp }
  const repos = reposOf(runner)
  if (repos.length === 0) return row
  row.projects = repos.map(projectOf)
  const lists = await Promise.all(repos.map(repo => listRunners($, repo)))
  const readLists = lists.filter((list): list is RunnerState[] => list !== null)
  row.online = sumOf(lists.map(onlineCountOf))
  row.busy = knownSumOf(lists.map(busyCountOf))
  row.runners = readLists.length === repos.length ? orderRunners(readLists) : undefined
  row.gitHub = gitHubAnswer(lists)
  row.queued = sumOf(await countRuns($, repos, 'queued', now))
  const texts = (await Promise.all(repos.map(repo => workflowTexts($, repo, now)))).flat()
  row.nextRun = soonestRun(texts, now) ?? undefined
  return row
}

const isInStartGrace = ({ startedAt }: RunnerView, now: number): boolean =>
  startedAt !== undefined && now - startedAt < START_GRACE_MS

// Another project's runners can have the same process names, so running processes alone do not prove that
// the set is on. When GitHub lists no runner for it (no repo, or an organization's runners, which a repo does
// not list), they are all there is to go by. After a Start that failed, only a runner online proves it;
// otherwise an unsure answer is no reason to call it off, and an offline one is, past Start's grace.
function isSetOn(row: RunnerView, shown: RunnerView | undefined, now: number): boolean {
  if (!row.isOn) return false
  if (row.gitHub === undefined || row.gitHub === 'online') return true
  if (shown?.isStartFailed) return false
  return row.gitHub === 'unsure' || (shown !== undefined && isInStartGrace(shown, now))
}

// A reading takes seconds of `gh` calls. What the buttons set meanwhile (Start's grace, Stop's
// question) comes from the row as it is now, not as it was when the reading began. Stop's question
// ends with the job it asked about (busy 0), so the next job is asked about again; a failed busy read
// (undefined) keeps it. A reload can reorder the list, so a row takes these only from its own label.
export function mergeReading(reading: RunnerView[], shown: RunnerView[] | undefined, now: number): RunnerView[] {
  return reading.map((row, i) => {
    const before = shown?.[i]?.label === row.label ? shown[i] : undefined
    const isOn = isSetOn(row, before, now)
    return {
      ...row,
      isOn,
      startedAt: before?.startedAt,
      // A failed Start stands until the runners come up or Start is pressed again.
      isStartFailed: before?.isStartFailed && !isOn ? true : undefined,
      isConfirming: Boolean(before?.isConfirming) && isOn && row.busy !== 0,
    }
  })
}

// The disk figures of each set's row, none for a set that shares its disk with a later one.
async function readDisks($: Engine, runners: Runner[], areUp: boolean[], now: number): Promise<DiskFields[]> {
  const disks: DiskFields[] = []
  for (const [index, runner] of runners.entries()) {
    const isInUse = runners.some((other, i) => areUp[i] && diskKeyOf(other) === diskKeyOf(runner))
    disks.push(diskShareOf(runners, index) === 'hidden' ? {} : await readDisk($, runner, isInUse, now))
  }
  return disks
}

async function readAll($: Engine): Promise<void> {
  const now = await $.clock.now()
  const runners = [...live.runners]
  const areUp: boolean[] = []
  for (const runner of runners) areUp.push(await isUp($, runner))
  // Before any `gh` call, which can take seconds: df would boot a distro that was shut down meanwhile.
  const disks = await readDisks($, runners, areUp, now)
  const reading: RunnerView[] = []
  for (const [index, runner] of runners.entries()) {
    const row = { ...(await readRunner($, runner, areUp[index] === true, now)), ...disks[index] }
    reading.push(diskShareOf(runners, index) === 'shared' ? { ...row, isDiskShared: true } : row)
  }
  await update($, view, shown => ({ rows: mergeReading(reading, shown?.rows, now) }))
  for (const index of runners.keys()) await followDemand($, index)
}

const isOnDemand = (runner: Runner): boolean =>
  runner.onDemand === true && Boolean(runner.start && runner.stop?.length) && reposOf(runner).length > 0

const demandKeyOf = (runner: Runner): string => `demand:${runner.label.toLowerCase()}`
const holdKeyOf = (runner: Runner): string => `hold:${runner.label.toLowerCase()}`

// A set has one record for every session, so one of them a minute asks GitHub and the others go by its answer. Two
// can still act at the same moment, which is why a set's commands do nothing the second time.
async function followDemand($: Engine, index: number): Promise<void> {
  const runner = live.runners[index]
  const row = (await read($, view))?.rows[index]
  if (!runner || row?.label !== runner.label || !isOnDemand(runner)) return
  // At every check, so a press that could not be saved reaches the other sessions once the store works.
  await loadPress($, runner)
  if (!isCheckDue(await loadDemand($, runner), await $.clock.now())) return
  const { hasOffline, ...work } = await readWork($, runner)
  // A hold that could not be read may be there, so it counts as one.
  const isHeld = (await readHold($, runner)) !== false
  const demand = { ...work, isShort: !row.isOn || hasOffline, isOn: row.isOn, isHeld }
  // Read again, since Start can be pressed during the reads above.
  const last = await loadDemand($, runner)
  const { action, record } = decideDemand(demand, last, await $.clock.now(), live.checkMs)
  await saveDemand($, runner, record)
  if (action === 'start') {
    await runStart($, index)
  }
  if (action === 'stop') {
    // Asked again right before, since a job can have started since.
    const { activeRuns, busy } = await readWork($, runner)
    if (activeRuns === 0 && busy === 0) await runStop($, index)
  }
  // The row shows the new state from a reading of its own, which check takes right after this one.
  if (action) live.isRecheck = true
}

// The queued runs come first: one that starts between the two reads is then in both of them, not in neither. An
// empty runner list proves no runner idle, since a repo does not list its organization's. A runner that one list shows
// offline counts whatever the other lists say.
type Work = Pick<Demand, 'activeRuns' | 'busy'> & { hasOffline: boolean }
async function readWork($: Engine, runner: Runner): Promise<Work> {
  const repos = reposOf(runner)
  const now = await $.clock.now()
  const queued = await countRuns($, repos, 'queued', now)
  const running = await countRuns($, repos, 'in_progress', now)
  const lists = await Promise.all(repos.map(repo => listRunners($, repo)))
  const busy = lists.map(list => (list?.length ? busyCountOf(list) : undefined))
  const hasOffline = lists.some(list => list?.some(each => each.state === 'offline'))
  return { activeRuns: knownSumOf([...queued, ...running]), busy: knownSumOf(busy), hasOffline }
}

async function loadDemand($: Engine, runner: Runner): Promise<DemandRecord | undefined> {
  const key = demandKeyOf(runner)
  return newerDemand(await $.store.get(key).catch(() => undefined), live.demands.get(key))
}

async function saveDemand($: Engine, runner: Runner, record: DemandRecord): Promise<void> {
  live.demands.set(demandKeyOf(runner), record)
  await $.store.set(demandKeyOf(runner), record).catch(() => undefined)
}

// Whether the set is held off; undefined when that could not be read.
async function readHold($: Engine, runner: Runner): Promise<boolean | undefined> {
  const press = await loadPress($, runner)
  const fileAt = await holdFileAt($, runner)
  if (press?.isHeld) return true
  if (press === null || fileAt === null) return undefined
  const isHeld = isHeldOff(press, fileAt, await $.clock.now())
  // The Start that could not see the file counts as having seen this one, so no later check compares clock times.
  if (!isHeld && press?.fileAt === null) {
    await $.store.set(holdKeyOf(runner), { ...press, fileAt }).catch(() => undefined)
  }
  return isHeld
}

// The last press on the set's row, undefined when there is none. One of this session's counts while it is the newest,
// and is saved again here until a read has seen it stored, since the store has no way to refuse an older press that
// another session writes at the same moment. With a store that cannot be read, only such a Stop is known to count:
// another session's Stop can be newer than a Start. Any other answer is null then.
async function loadPress($: Engine, runner: Runner): Promise<HoldRecord | undefined | null> {
  const key = holdKeyOf(runner)
  const read = await $.store.get(key).then(
    stored => ({ stored: stored as HoldRecord | undefined }),
    () => undefined,
  )
  const pending = live.pendingPresses.get(key)
  if (!read) return pending?.isHeld ? pending : null
  if (!pending) return read.stored
  const newest = newerPress(read.stored, pending, await $.clock.now())
  if (newest === pending) await $.store.set(key, pending).catch(() => undefined)
  // Unless Start or Stop was pressed again here during the read.
  else if (live.pendingPresses.get(key) === pending) live.pendingPresses.delete(key)
  return newest
}

// When a script last wrote the set's hold file, `<label>.hold` beside the list: undefined without one, null when the
// folder is there and could not be listed.
async function holdFileAt($: Engine, runner: Runner): Promise<number | undefined | null> {
  const list = await listPath($)
  const folder = list.slice(0, list.lastIndexOf('/'))
  const entries = await $.fs.list(folder).catch(() => undefined)
  if (!entries) return (await isMissing($, folder)) ? undefined : null
  return entries.find(entry => entry.name.toLowerCase() === `${runner.label}.hold`.toLowerCase())?.mtimeMs
}

// Whether a path is known not to exist: the nearest folder above it that can be listed, short of a drive's root, does
// not hold it.
async function isMissing($: Engine, path: string): Promise<boolean> {
  const end = path.lastIndexOf('/')
  if (end <= 0 || path[end - 1] === ':') return false
  const entries = await $.fs.list(path.slice(0, end)).catch(() => undefined)
  const name = path.slice(end + 1).toLowerCase()
  return entries ? !entries.some(entry => entry.name.toLowerCase() === name) : isMissing($, path.slice(0, end))
}

// Whether the press is the newest one, which it is unless another was made since.
async function savePress($: Engine, runner: Runner, press: HoldRecord): Promise<boolean> {
  const key = holdKeyOf(runner)
  const fileAt = await holdFileAt($, runner)
  const now = await $.clock.now()
  if (newerPress(live.pendingPresses.get(key), press, now) !== press) return false
  live.pendingPresses.set(key, { ...press, fileAt })
  const newest = await loadPress($, runner)
  return !newest || (newest.at === press.at && newest.isHeld === press.isHeld)
}

// One reading at a time: a check asked for while one runs (a slow `gh`, a button press) runs once
// after it, so readings never pile up and a press still sees a reading taken after it.
async function check($: Engine): Promise<void> {
  if (live.isChecking) {
    live.isRecheck = true
    return
  }
  live.isChecking = true
  try {
    do {
      live.isRecheck = false
      await readAll($)
    } while (live.isRecheck)
  } finally {
    live.isChecking = false
  }
}

async function readZone($: Engine): Promise<void> {
  const offset = Number((await run($, READ_ZONE))?.trim() ?? NaN)
  if (Number.isInteger(offset)) live.zoneOffset = offset
}

// A new interval from the settings file takes over at the next tick of the old one.
function armChecks($: Engine): void {
  const period = live.checkMs
  const tick = $.clock.every(period, () => {
    if (live.checkMs !== period) {
      tick.cancel()
      armChecks($)
    }
    void check($).catch(() => undefined)
  })
}

// Once per module load. Every caller waits for the one start: an add that lands mid-start (a reload's)
// joins the list after the start has read it, instead of being dropped by that read.
const start = ($: Engine): Promise<void> => (live.started ??= startOnce($).catch(() => undefined))
async function startOnce($: Engine): Promise<void> {
  live.runners = [...RUNNERS, ...(await readList($))]
  if (live.runners.length > 0) await arm($)
}

// The timers and the first reading, once there is a runner to read: at the start, or at the first
// `/runners add` of a session that began with none.
async function arm($: Engine): Promise<void> {
  if (live.isArmed) return
  live.isArmed = true
  live.isWindows = (await $.env.get('OS')) === 'Windows_NT'
  await readZone($)
  armChecks($)
  $.clock.every(HOUR_MS, () => void readZone($).catch(() => undefined))
  // The first reading can take many `gh` calls: session start and the first turn never wait for it.
  void check($).catch(() => undefined)
}

const MKDIR_SCRIPT = 'require("fs").mkdirSync(process.argv[1],{recursive:true})'

// `/runners add`: the runner joins this machine's list file and this session's row at once; other sessions
// list it at their next start. A file that exists but cannot be read is never written over.
async function addRunner($: Engine, words: string[]): Promise<string> {
  const runner = parseAdd(words)
  if ('error' in runner) return runner.error
  // After a hot reload the command can come first: set up as turn.start would, so the list is known.
  await start($)
  const name = runner.label.toLowerCase()
  const isListedHere = live.runners.some(r => r.label.toLowerCase() === name)
  if (isListedHere) return `A runner named "${runner.label}" is already listed.`
  const path = await listPath($)
  const dir = path.slice(0, path.lastIndexOf('/'))
  const read = await $.fs.read(path).then(String, () => undefined)
  const isThere = (await $.fs.list(dir).catch(() => [])).some(entry => entry.name === 'runners.json')
  if (read === undefined && isThere) return `Could not read ${path}; nothing was changed.`
  const next = withRunner(read, runner)
  if ('error' in next) return next.error
  await run($, ['node', '-e', MKDIR_SCRIPT, dir])
  const isSaved = await $.fs.write(path, next.text).then(
    () => true,
    () => false,
  )
  if (!isSaved) return `Could not write ${path}; nothing was changed.`
  live.runners = [...live.runners, runner]
  if (live.isArmed) void check($).catch(() => undefined)
  else await arm($)
  const repos = reposOf(runner)
  const repo = repos.length ? `, ${repos.length > 1 ? 'repos' : 'repo'} ${repos.join(', ')}` : ''
  return (
    `Added "${runner.label}" (${runner.processes.join(', ')}${repo}) to ${path}. ` +
    'For Start and Stop buttons, add "start" and "stop" commands to its entry there (see hooks/rules.ts).'
  )
}

async function setRow($: Engine, index: number, change: Partial<RunnerView>): Promise<void> {
  await update($, view, shown => {
    const rows = [...(shown?.rows ?? [])]
    if (rows[index]) rows[index] = { ...rows[index], ...change }
    return { rows }
  })
}

async function pressStart($: Engine, index: number): Promise<void> {
  const runner = live.runners[index]
  if (!runner?.start) return
  // Recorded before the command, as a start by the mod is, so no check runs it a second time beside this one.
  if (isOnDemand(runner)) {
    const now = await $.clock.now()
    const isNewest = await savePress($, runner, { isHeld: false, at: now })
    if (!isNewest) return check($).catch(() => undefined)
    await saveDemand($, runner, { checkedAt: now, startedAt: now })
  }
  await runStart($, index)
  await check($).catch(() => undefined)
}

async function runStart($: Engine, index: number): Promise<void> {
  const runner = live.runners[index]
  if (!runner?.start) return
  // A command that cannot launch, exits non-zero or outlives its 30 s says so on the row, as a service
  // manager reports a failed start, instead of the row waiting on runners that never come.
  const isStartFailed = (await run($, runner.start)) === null
  await setRow($, index, pressResult(isStartFailed, await $.clock.now()))
  // Stop can be pressed while the command runs, in any session, and its own commands can then end first. Only a hold
  // that was read counts here: on a guess, the stop would cut the job of a runner that was on already.
  if (isOnDemand(runner) && (await readHold($, runner)) === true) await runStop($, index)
}

async function runStop($: Engine, index: number): Promise<void> {
  for (const argv of live.runners[index]?.stop ?? []) await run($, argv)
  await setRow($, index, { isConfirming: false, startedAt: undefined })
}

const readBusy = async ($: Engine, repos: string[]): Promise<number | undefined> =>
  knownSumOf((await Promise.all(repos.map(repo => listRunners($, repo)))).map(busyCountOf))

// A busy runner is in the middle of a job (a nightly suite can run for hours): Stop asks once more.
// The busy count is read again at the press: the last check can be minutes old, and a job that started
// since must still get the question.
async function pressStop($: Engine, index: number): Promise<void> {
  const row = (await read($, view))?.rows[index]
  const runner = live.runners[index]
  const repos = runner ? reposOf(runner) : []
  // Before the question to GitHub, which can take a while: a Start pressed during it is the newer one.
  const at = await $.clock.now()
  const fresh = row && !row.isConfirming && repos.length > 0 ? await readBusy($, repos) : undefined
  const busy = fresh ?? row?.busy
  if (row && (busy ?? 0) > 0 && !row.isConfirming) return setRow($, index, { busy, isConfirming: true })
  // Before the commands: another session's check between them and the hold would start the set again.
  const isNewest = !runner || !isOnDemand(runner) || (await savePress($, runner, { isHeld: true, at }))
  if (isNewest) await runStop($, index)
  await check($).catch(() => undefined)
}

/** What a Start press leaves on its row: the time of a Start that worked, or the failure. A command that timed
 * out may still have started the runners, so a failure stands only until the set is on. */
export function pressResult(isStartFailed: boolean, now: number): Pick<RunnerView, 'startedAt' | 'isStartFailed'> {
  return { startedAt: isStartFailed ? undefined : now, isStartFailed }
}

// A set serving one repo named as its label adds nothing after the label: 'my-game on', not 'my-game on (my-game)'.
const isNamedAfterLabel = (row: RunnerView): boolean =>
  row.projects?.length === 1 && row.projects[0]?.toLowerCase() === row.label.toLowerCase()

// The runners' own parts when their list is known, else the counts; 'starting' alone while none is online yet.
function countParts(row: RunnerView, isStarting: boolean): string[] {
  if (isStarting && row.online === 0) return ['starting']
  if (row.runners?.length) return row.runners.map(runner => `${runner.name} ${runner.state}`)
  const parts: string[] = []
  if (row.online !== undefined) parts.push(`${row.online} online`)
  if (row.busy) parts.push(`${row.busy} busy`)
  return parts
}

export function rowText(row: RunnerView, now: number, zoneTime: (ms: number) => string): string {
  const projects = row.projects?.length && !isNamedAfterLabel(row) ? ` (${row.projects.join(', ')})` : ''
  // A row already on has started, whatever its last press reported.
  const isFailed = row.isStartFailed === true && !row.isOn
  const isStarting = isInStartGrace(row, now) && !isFailed
  const parts = [`${row.label} ${row.isOn ? 'on' : 'off'}${projects}`, ...countParts(row, isStarting)]
  if (row.queued) parts.push(`${row.queued} queued`)
  if (row.nextRun !== undefined) parts.push(`next ${zoneTime(row.nextRun)} (scheduled)`)
  const disk = diskText(row)
  if (disk !== undefined) parts.push(disk)
  if (isFailed) parts.push('start failed')
  return parts.join(' · ')
}

// Hours and minutes in the host's zone; without a zone reading the time is UTC and says so.
export function clockTime(ms: number, offsetMinutes: number | null): string {
  const hhmm = new Date(ms - (offsetMinutes ?? 0) * 60_000).toISOString().slice(11, 16)
  return offsetMinutes === null ? `${hhmm} UTC` : hhmm
}

// The settings file at the session's start, before any tool call: the settings module follows it from
// there. Read here, since an engine handle is never passed into another file.
async function readSettings($: Engine): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const config = (givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))) ?? `${home}/.claude`
  const file = await $.fs.read(`${config}/mods-data/runners/settings.json`.replace(/\\/g, '/')).catch(() => '')
  const manifest = (dir: string) => $.fs.read(`${$.plugin.root}${dir}/plugin.json`)
  applyFile(String(file), String(await manifest('/.claude-plugin').catch(() => manifest('').catch(() => ''))))
}

export const register: Register = (on, options) => {
  // The settings come from the mod's own file over the loaded options, read again as it changes.
  settings(on, options, values => {
    live.checkMs = Math.max(15, Number(values.checkSeconds ?? 60)) * 1000
  })

  on('session.start', async ($, e, next) => {
    // A settings file that cannot be read never costs the start: the loaded options stand.
    await readSettings($).catch(() => undefined)
    const result = await next(e)
    await start($)
    await $.command.register({
      name: 'runners',
      description: "The local CI runners' state. Also: add, settings, set, phone, help",
      argumentHint: ARGUMENT_HINT,
    })
    return result
  })
  // Typed with no word over Remote Control (the phone, the web, Desktop viewing a CLI session), where no
  // row draws: the bare command answers with the phone text.
  on('command.run', { command: 'runners' }, async ($, e) => ({
    text: await runCommand($, e.args.trim() || (e.origin?.kind === 'bridge' ? 'phone' : '')),
  }))
  // A Desktop session joins its surface after session.start, and a hot reload skips session.start.
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    await start($)
    return result
  })
  on('turn.start', async ($, e, next) => {
    await start($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const inner = await next(e)
    const rows = (await read($, view))?.rows ?? []
    if (e.props.hasSurvey || rows.length === 0) return inner
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    return (
      <Box flexDirection="column">
        {inner}
        {rows.map((row, i) => (
          <Box key={`runner-${i}`}>
            <Text color={row.isOn ? 'green' : undefined} dimColor={!row.isOn} wrap="truncate-end">
              ⚙ {rowText(row, now, ms => clockTime(ms, live.zoneOffset))}{' '}
            </Text>
            {!row.isOn && live.runners[i]?.start ? (
              <Button key={`runner-start-${i}`} label="Start" onPress={() => void pressStart($, i)} />
            ) : null}
            {row.isOn && live.runners[i]?.stop ? (
              <Button
                key={`runner-stop-${i}`}
                label={row.isConfirming ? 'Stop anyway (a job is running)' : 'Stop'}
                onPress={() => void pressStop($, i)}
              />
            ) : null}
          </Box>
        ))}
      </Box>
    )
  })
}

const ARGUMENT_HINT = '[help | add | settings | set | phone]'
const HELP = [
  '/runners: the local CI runners in a row above the prompt, with Start and Stop.',
  "  /runners           each runner's state",
  '  /runners add       list a runner set: /runners add <name> <program>[,<program>...] [owner/repo[,owner/repo...]]',
  '  /runners settings  open the settings pane',
  '  /runners set       change a setting: set <name> <value>; alone, list them',
  '  /runners phone     the same as text, for phone chats',
  '  /runners help      this list',
].join('\n')

// `/runners [help | add | settings | phone]`; with no argument, each runner's last reading. Another word
// gets the list. `phone` marks each runner with a coloured square, as the row's colour does not reach a chat.
async function runCommand($: Engine, args: string): Promise<string> {
  const [verb = '', ...words] = args.trim().split(/\s+/)
  if (verb === 'settings') {
    await $.ui.open({ id: SETTINGS_PANE, title: 'Runners settings', focus: true })
    return 'Opened the runners settings.'
  }
  if (verb === 'add') return addRunner($, words)
  if (verb && verb !== 'phone') return HELP
  if (live.runners.length === 0)
    return (
      "No runners listed yet. The row shows your local CI runners (on or off, each runner's state, queued and " +
      'scheduled runs) once you list one: /runners add <name> <program>[,<program>...] ' +
      '[owner/repo[,owner/repo...]], for ' +
      'example /runners add ci Runner.Listener me/my-game. Start and Stop commands go in ' +
      '~/.claude/mods-data/runners/runners.json; hooks/rules.ts shows every field.'
    )
  const rows = (await read($, view))?.rows ?? []
  if (rows.length === 0) return 'Reading the runners; ask again in a moment.'
  const now = await $.clock.now()
  const lines = rows.map(row => `⚙ ${rowText(row, now, ms => clockTime(ms, live.zoneOffset))}`)
  if (verb !== 'phone') return lines.join('\n')
  const marked = lines.map((line, i) => `${rows[i]?.isOn ? '🟩' : '⬜'} ${line}`)
  return [...marked, '/runners help for more'].join('\n')
}
