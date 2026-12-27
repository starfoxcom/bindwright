import { atom, update, type EngineInterface, type Hook, type Register } from 'claude-code'

import type { Watch } from '../types'
import { commandSteps, editSteps, mayBeOn, type WorkStep } from './branch'
import { isCommitOrPush, isPreview, isPushOrPr, mergedNumber, targetFolder } from './command'
import { latchedStepBack, noteLookup } from './early-lookups'
import { laterPushRefusal, noteOpened, notePushed, openingRefusal } from './first-round'
import { gh, headOf, isClosed, prOfBranch, prWorkOf, PR_URL } from './pr-view'
import { actionsIncident, STATUS_EVERY_MS, STATUS_SCRIPT, STUCK_MS } from './incident'
import {
  hardStopRefusal, isHardStop, lookupTopic, redStreak, researchRefusal, roundsText, stepBackOf, withTopic,
} from './rounds'
import { givenDir, applyFile, register as settings, SETTINGS_PANE } from './settings'
import {
  dataFolder, ensureDir, readRounds, recordRounds, redRoundsOf, roundsLookup, statePath,
} from './store'
import { isSameRun, PENDING, reconcile, settle } from './settle'
import { withReview } from './deep-start'
import { logEvent } from './events'
import { wakeText } from './wake'
import { claimWake, isRecorded, wakeKey } from './wakes'
import { keyOf, phoneText, registerView, STOP_PREFIX, summary } from './view'
import { isJudgedPass, isNothingToWatch, readChecks, withMergeable, withWorkflows } from './checks'
import { claim, followId, INSTANCE, ownerAfterTakeover } from './owner'
import { HELP, HINT } from './help'
import { checkRuns, noteRun, registerRuns, takeRunNotes } from './runs'
import {
  beforeWorkflowStart, checkWorkflowRuns, restoreWorkflowWatches, stopWorkflowWatches, takeWorkflowNotes,
  watchRunTool, workflowWatchLines,
} from './workflow-runs'
export { HELP } from './help'
export { MKDIR_SCRIPT } from './store'
export { wakeText } from './wake'
export { claimWake } from './wakes'

// `gh pr create` prints the new PR's address on a line of its own; one inside a body it echoes does not count.
const PR_URL_LINE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\s*$/m

// True when a command's output shows it opened a PR, not just previewed one.
function hasOpenedPr(command: string, isPowerShell: boolean, output: unknown): boolean {
  const stdout = String((output as { stdout?: unknown } | undefined)?.stdout ?? '')
  return !isPreview(command, isPowerShell) && PR_URL_LINE.test(stdout)
}
// For an hour after this session pushed to a PR (or asked to watch it), a new head on it is the session's own
// and wakes it; later, it is someone else's push and only updates the row. Past that hour a settled watch
// asks GitHub about its PR every RECHECK_MS instead of every poll.
const OWN_HEAD_MS = 60 * 60_000
const RECHECK_MS = 10 * 60_000
/** Whether a head that shows now was pushed by someone else: the session's last push is past the hour. */
const isForeign = (watch: Watch, now: number) => now - (watch.pushedAt ?? watch.startedAt) >= OWN_HEAD_MS

const live = {
  pollMs: 30_000,
  timeoutMs: 60 * 60_000,
  watches: [] as Watch[],
  /** When each long-settled watch (by id) last asked GitHub about its PR: memory only. */
  rechecked: new Map<string, number>(),
  /** The load's one start: claim, sweep, load, poll. Every hook awaits it, so none acts mid-claim. */
  started: undefined as Promise<void> | undefined,
  /** Poll timer; a /clear stops it, notes the ended id for load, and retires a retired instance for good. */
  tick: undefined as { cancel: () => void } | undefined,
  endedId: undefined as string | undefined,
  isRetiredForGood: false,
  stateId: undefined as string | undefined,
  /** The last save failed: memory holds watches the file may lack. */
  isUnsaved: false,
  /** Counts the changes made outside a poll (a new watch, a stop, a merge), so a poll can tell. */
  generation: 0,
  /** Saved with the watches: a reload mid-turn loads it, since that turn started in the old module. */
  isTurnRunning: false,
}

// Every session leaves a state file, a run watches file, an owner file and an event log behind. Once per load, those
// of other sessions not written for SWEEP_DAYS are removed, never the settings
// (`node <plugin root>/scripts/sweep.cjs <folder> <this session's id> <days>`; test-helper/sweep.spec.cjs runs it).
const SWEEP_DAYS = 2
export const SWEEP_SCRIPT = 'scripts/sweep.cjs'

async function sweep($: EngineInterface): Promise<void> {
  const path = await statePath($)
  const args = [path.slice(0, path.lastIndexOf('/')), await $.session.id(), String(SWEEP_DAYS)]
  const script = `${$.plugin.root}/${SWEEP_SCRIPT}`
  await $.process.run(['node', script, ...args], { timeoutMs: 20_000 }).catch(() => undefined)
}

// At the entry check of every hook and poll: a resumed id's saved watches join memory (owner.ts).
async function followSession($: EngineInterface): Promise<void> {
  try {
    if (!(await followId($, await dataFolder($), live))) return
    await restoreWorkflowWatches($)
    await publish($)
  } catch {
    // The id or the folder cannot be read: memory stays as it is.
  }
}

// The owner claim and the retirement check live in owner.ts; neither ever rejects a hook. An older
// owner's name is replaced by this one's, and the watches it saved join memory in followSession.
async function claimOwner($: EngineInterface): Promise<void> {
  try {
    const folder = await dataFolder($)
    await ensureDir($, folder)
    await claim($, folder)
  } catch {
    // No owner file: every instance stays active.
  }
}

export async function isRetired($: EngineInterface): Promise<boolean> {
  if (live.isRetiredForGood) return true
  try {
    const folder = await dataFolder($)
    if ((await ownerAfterTakeover($, folder)) === 'newer') return true
    await followSession($)
    return false
  } catch {
    return false
  }
}

// A failed write never rejects a hook: the push it follows has already run.
// The band (view.tsx) reads the watches from session state; every save and load hands it a copy.
const shown = atom({ plugin: 'ci-watch', key: 'watches' } as const, [])

async function publish($: EngineInterface): Promise<void> {
  const withRounds = await roundsLookup($)
  await update($, shown, () => withRounds(live.watches))
}

async function save($: EngineInterface): Promise<void> {
  try {
    const path = await statePath($)
    await ensureDir($, path.slice(0, path.lastIndexOf('/')))
    await $.fs.write(path, JSON.stringify({ watches: live.watches, isTurnRunning: live.isTurnRunning }))
    live.isUnsaved = false
  } catch {
    // Memory stays the truth (the file may lack a new watch or still hold stopped ones), and the next
    // poll saves again.
    live.isUnsaved = true
  }
  // The band shows memory, so it stays current while the file cannot be written.
  await publish($)
}

type Saved = { watches?: Watch[]; isTurnRunning?: boolean }

async function readState($: EngineInterface, path?: string): Promise<Saved | undefined> {
  try {
    return JSON.parse(String(await $.fs.read(path ?? (await statePath($))))) as Saved
  } catch {
    return undefined
  }
}

async function readSaved($: EngineInterface): Promise<Watch[] | undefined> {
  return (await readState($))?.watches
}

// After a /clear the new id has no state file until its first save: the ended id's file stands in.
async function load($: EngineInterface): Promise<void> {
  const ended = live.endedId && (await statePath($)).replace(/[^/]+\.json$/, `${live.endedId}.json`)
  const saved = (await readState($)) ?? (ended ? await readState($, ended) : undefined)
  live.watches = saved?.watches ?? []
  live.isTurnRunning = Boolean(saved?.isTurnRunning)
  live.stateId = await $.session.id()
  await restoreWorkflowWatches($, live.endedId)
  logEvent($, 'loaded', `${live.watches.length} watches, turn ${live.isTurnRunning ? 'running' : 'idle'}`)
  await publish($)
}

// Saved at once: an instance loaded by a reload mid-turn reads it from the file.
async function setTurnRunning($: EngineInterface, isRunning: boolean): Promise<void> {
  if (live.isTurnRunning === isRunning) return
  live.isTurnRunning = isRunning
  logEvent($, 'turn', isRunning ? 'started' : 'ended')
  await save($)
}

// Forgets the watches `isStopped` picks: one for the band's stop button, all for `/ci-watch stop`.
async function stopWatches($: EngineInterface, isStopped: (w: Watch) => boolean, why: string): Promise<void> {
  for (const w of live.watches.filter(isStopped)) logEvent($, 'dropped', why, w)
  live.watches = live.watches.filter(w => !isStopped(w))
  live.generation++
  await save($)
}

// The refusal for an edit, commit or push on a PR of this session with a step back latched, or
// undefined. A closed PR owes nothing, and work on another branch goes on.
async function owedResearch(
  $: EngineInterface,
  steps: readonly WorkStep[] | null,
  command?: string,
): Promise<string | undefined> {
  for (const w of live.watches.filter(w => w.stepBackTopics)) {
    if (await isClosed($, w.repo, w.number)) continue
    if (!(await mayBeOn($, await prWorkOf($, w), steps, command))) continue
    return researchRefusal(`${w.repo}#${w.number}`, await redRoundsOf($, w), w.stepBackNeeded, w.stepBackTopics)
  }
  return undefined
}

// The refusal for an edit owed a step back, judged by the folder its file really is in.
async function editRefusal($: EngineInterface, e: unknown): Promise<string | undefined> {
  return owedResearch($, await editSteps($, e))
}

// The refusal for a commit or push while a PR this session watches is still open at the hard stop, or
// undefined: the rebuild starts once the PR is closed.
async function owedRebuild($: EngineInterface): Promise<string | undefined> {
  for (const w of live.watches) {
    const red = await redRoundsOf($, w)
    if (!isHardStop(red) || (await isClosed($, w.repo, w.number))) continue
    return hardStopRefusal(`${w.repo}#${w.number}`, red)
  }
  return undefined
}

// After a `gh pr merge` (`merged`: its PR number, 0 for the branch's PR, so every finished watch is a
// candidate). A watch is dropped only once GitHub says its PR is merged or closed: `--auto` only queues the
// merge, and a refused merge leaves the PR open, and either way the watch still has to wake the session.
async function forgetMerged($: EngineInterface, merged: number): Promise<void> {
  const candidates = live.watches.filter(w => (merged ? w.number === merged : w.outcome))
  const gone: Watch[] = []
  for (const w of candidates) if (await isClosed($, w.repo, w.number)) gone.push(w)
  if (gone.length === 0) return
  for (const w of gone) logEvent($, 'dropped', 'merged or closed after gh pr merge', w)
  live.watches = live.watches.filter(w => !gone.some(g => isSameRun(g, w)))
  live.generation++
  await save($)
}

// After a push or `gh pr create`: `gh pr create` prints the new PR's URL; otherwise ask about the branch in
// the folder the command ran in. A branch name can be reused after its PR closed, and gh then answers with
// that closed PR, so only an open PR (or one whose state gh left out) is watched.
async function watchPushed($: EngineInterface, command: string, isPowerShell: boolean, output: unknown) {
  const created = PR_URL.exec(JSON.stringify(output ?? ''))
  if (created) {
    const [, repo, number] = created
    await startWatch($, repo!, Number(number), await headOf($, repo!, Number(number)))
    return
  }
  const folder = targetFolder(command, (await $.env.get('OS')) === 'Windows_NT', isPowerShell)
  const pr = (await prOfBranch($, folder)) ?? (await prOfBranch($))
  if (pr && (pr.state === undefined || pr.state === 'OPEN')) await startWatch($, pr.repo, pr.number, pr.headSha)
  else logEvent($, 'no watch', pr ? `the branch's PR is ${pr.state}` : `no PR for the branch in ${folder ?? 'cwd'}`, pr)
}

// `/ci-watch rounds [<pr>]`, the PR as a number in this folder's repo or as `owner/name#N` in any.
async function roundsCommand($: EngineInterface, args: string): Promise<string> {
  const match = /^rounds(?:\s+(?:([\w.-]+\/[\w.-]+)#|#)?(\d+))?\s*$/.exec(args)
  if (!match) return HELP
  const [, repo, number] = match
  const pr = await prOfBranch($, undefined, number, repo)
  if (!pr && number) return repo ? `No PR ${repo}#${number}.` : `No PR #${number} in this folder's repo.`
  if (!pr) return "This folder's branch has no PR."
  return roundsText(`${pr.repo}#${pr.number}`, (await readRounds($))[`${pr.repo}#${pr.number}`])
}

// A push that moves no commit (tags, "Everything up-to-date") keeps the watch on that head, settled or
// not, so it wakes the session once. `isAsked`: the watch tool, which starts over on request.
async function startWatch(
  $: EngineInterface,
  repo: string,
  number: number,
  headSha: string,
  isAsked = false,
): Promise<Watch> {
  const startedAt = await $.clock.now()
  // Found after the last wait and replaced in the same step: a poll that lands during a wait swaps the
  // watch's object, so a match taken before it would stamp a copy no longer listed.
  const same = live.watches.find(w => w.repo === repo && w.number === number && w.headSha === headSha)
  if (same && !isAsked) {
    // GitHub may not name the pushed commit yet: the head that shows within the hour is this session's.
    const pushed = { ...same, pushedAt: startedAt, isSilent: undefined }
    live.watches = live.watches.map(w => (w === same ? pushed : w))
    live.generation++
    logEvent($, 'watch kept', 'pushed again at the same head', pushed)
    await save($)
    return pushed
  }
  const id = `${startedAt}-${Math.random().toString(36).slice(2)}`
  // A step back stays latched on the PR across a new watch of it: only lookups or a stop lift it.
  const latched = live.watches.find(w => w.repo === repo && w.number === number && w.stepBackTopics)
  const fresh: Watch = {
    ...(latched ? stepBackOf(latched) : {}),
    ...{ repo, number, headSha, startedAt, checks: {}, stablePolls: 0, id, pushedAt: startedAt },
  }
  live.watches = [...live.watches.filter(w => !(w.repo === repo && w.number === number)), fresh]
  live.generation++
  logEvent($, 'watch started', isAsked ? 'asked with the watch tool' : 'after a push or gh pr create', fresh)
  await save($)
  return fresh
}

// A settled watch stays on the row until its PR is merged or closed, here or outside this session (the web
// page), or the user stops it: a PR that is still open is unfinished work, red or green. A head that moved
// restarts it: right after a push GitHub can still name the old commit, so the push found the settled
// watch, and its new commit is caught here. Past OWN_HEAD_MS the new head is someone else's push: the
// restarted watch keeps the row current and wakes no session.
async function recheckSettled($: EngineInterface, watch: Watch, now: number): Promise<Watch | undefined> {
  const isOwn = !isForeign(watch, now)
  const key = watch.id ?? `${watch.repo}#${watch.number}`
  if (!isOwn && now - (live.rechecked.get(key) ?? -Infinity) < RECHECK_MS) return watch
  if (!isOwn) live.rechecked.set(key, now)
  let view: { state?: string; headRefOid?: string } = {}
  try {
    view = JSON.parse(
      await gh($, ['pr', 'view', String(watch.number), '--repo', watch.repo, '--json', 'state,headRefOid']),
    )
  } catch {
    // Unknown: kept as it is until the next poll.
  }
  if (view.state === 'MERGED' || view.state === 'CLOSED') return undefined
  const head = String(view.headRefOid ?? '')
  if (!head || head === watch.headSha) return watch
  const id = `${now}-${Math.random().toString(36).slice(2)}`
  const { repo, number } = watch
  const fresh: Watch = { repo, number, headSha: head, startedAt: now, checks: {}, stablePolls: 0, id }
  // A latched step back stays on the PR when its head moves: only lookups or a stop lift it.
  const stepBack = watch.stepBackTopics ? stepBackOf(watch) : {}
  return { ...fresh, ...stepBack, pushedAt: watch.pushedAt ?? watch.startedAt, ...(isOwn ? {} : { isSilent: true }) }
}

// GitHub's status, read at most every few minutes and only while some watch waits long past a normal run.
const status: { readAt?: number; incident?: string } = {}
async function readIncident($: EngineInterface, now: number): Promise<string | undefined> {
  if (status.readAt !== undefined && now - status.readAt < STATUS_EVERY_MS) return status.incident
  status.readAt = now
  const r = await $.process.run(['node', '-e', STATUS_SCRIPT], { timeoutMs: 20_000 }).catch(() => null)
  status.incident = r && r.exitCode === 0 ? actionsIncident(r.stdout) : undefined
  return status.incident
}

// A watch whose checks sit pending past STUCK_MS while GitHub reports an Actions incident wakes the session
// once with the incident's name (the row shows it too), instead of waiting out the time limit in silence.
// Returns whether a watch changed.
async function noteIncidents($: EngineInterface, now: number): Promise<boolean> {
  // Some check still pending (or none reported yet): a watch only confirming finished checks is not stuck.
  const isPending = (w: Watch) => {
    const buckets = Object.values(w.checks)
    return buckets.length === 0 || buckets.some(bucket => PENDING.has(bucket))
  }
  const isWaiting = (w: Watch) =>
    !w.outcome && !w.isSilent && !w.incident && now - w.startedAt > STUCK_MS && isPending(w)
  if (!live.watches.some(isWaiting)) return false
  const incident = await readIncident($, now)
  if (!incident) return false
  // Another load may have noted it while this one read GitHub (two stay active when the owner file cannot
  // be written): its saved note stands as saved, still held or already sent, and no second one is made.
  const saved = await readSaved($)
  const notedBy = (w: Watch) => saved?.find(s => s.id === w.id && s.headSha === w.headSha && s.incident)
  live.watches = live.watches.map(w => {
    if (!isWaiting(w)) return w
    const noted = notedBy(w)
    if (noted) return { ...w, incident: noted.incident, incidentPending: noted.incidentPending }
    return { ...w, incident, incidentPending: true }
  })
  return true
}

// The saved watches a poll starts from. A watch memory holds that the file lacks was dropped by another load's
// save, and the log says so.
function fromSaved($: EngineInterface, saved: Watch[]): Watch[] {
  const isLost = (w: Watch) => !saved.some(s => s.repo === w.repo && s.number === w.number)
  const why = 'not in the saved file: another load saved over it'
  for (const w of live.watches.filter(isLost)) logEvent($, 'dropped', why, w)
  return saved
}

// Which settled watches wake the session (`due`) and why each of the others does not.
function logWakes($: EngineInterface, toWake: Watch[], due: Watch[], recorded: Watch[] | undefined): void {
  const skipWhy = (w: Watch) =>
    isRecorded(recorded, w) ? 'another load recorded it settled' : 'this load already woke for it'
  for (const w of toWake.filter(w => !due.includes(w))) logEvent($, 'wake skipped', skipWhy(w), w)
  const heldWhy = live.isTurnRunning ? 'a turn is running: a tool result or the next idle poll sends it' : 'sending'
  for (const w of due) logEvent($, 'wake held', heldWhy, w)
}

async function poll($: EngineInterface): Promise<void> {
  // Start from the saved state: a hot reload can leave an earlier instance's timer running beside
  // this one, and reading the file keeps a watch the other already settled from waking twice. With
  // no saved file yet, or after a failed save, the watches in memory stand. So do they when a push or a
  // stop landed during the read: the file it read is older than memory.
  const generation = live.generation
  const start = live.isUnsaved ? undefined : await readSaved($)
  if (start && live.generation === generation) live.watches = fromSaved($, start)
  const now = await $.clock.now()
  let changed = false
  const kept: Watch[] = []
  const settled: Watch[] = []
  for (const watched of live.watches) {
    let current = watched
    if (current.outcome) {
      const rechecked = await recheckSettled($, current, now)
      if (!rechecked) logEvent($, 'dropped', 'merged or closed', current)
      if (rechecked !== current) changed = true
      if (rechecked?.outcome) kept.push(rechecked)
      if (!rechecked || rechecked.outcome) continue
      current = rechecked
    }
    const head = await headOf($, current.repo, current.number)
    const base =
      head && head !== current.headSha
        ? {
            ...current,
            headSha: head,
            // Pinned as recheckSettled pins it: a watch saved before pushes were stamped keeps its push's
            // time, never the restart's, so a later head is judged from the same push.
            pushedAt: current.pushedAt ?? current.startedAt,
            startedAt: now,
            stablePolls: 0,
            checks: {},
            quietSince: undefined,
            incident: undefined,
            incidentPending: undefined,
            deep: undefined,
            isSilent: isForeign(current, now) || undefined,
          }
        : current
    // A failed read leaves only the time limit to settle the watch meanwhile.
    const checks = await readChecks($, base)
    const asked = await withWorkflows($, base, checks, now)
    // A repo with no CI settles as a time-out, so the session hears once that nothing will come.
    const polled = isNothingToWatch(asked, checks, now)
      ? { ...asked, outcome: 'timeout' as const, settledAt: now }
      : checks
      ? await withMergeable($, await withReview($, settle(asked, checks, now, live.timeoutMs, live.pollMs), now), now)
      : now - asked.startedAt > live.timeoutMs
        ? { ...asked, outcome: 'timeout' as const, settledAt: now }
        : asked
    // Settled: its own wake says it all, so an incident note not sent yet is dropped. The load that settled
    // it is named, so its own save is never read as another load's wake.
    const next = polled.outcome ? { ...polled, incidentPending: undefined, settledBy: INSTANCE } : polled
    kept.push(next)
    changed = true
    if (next.outcome) settled.push(next)
  }
  for (const w of settled) logEvent($, 'settled', `${w.outcome}${w.isSilent ? ', on a head pushed by another' : ''}`, w)
  const polled = kept.map(w => ({ ...w, polledAt: now, pollMs: live.pollMs }))
  const stepBacks = await recordRounds($, settled)
  // A push, a stop or a merge while this poll waited on gh changed the list: lay the results over it.
  live.watches = live.generation === generation ? polled : reconcile(live.watches, polled)
  // Found by watch and head, not identity: a push made meanwhile is laid onto the polled copy, and the
  // watch as it is now decides whether it is silent. One stopped or restarted meanwhile is not found.
  const toWake = live.watches.filter(w => w.outcome && !w.isSilent && settled.some(s => isSameRun(s, w)))
  // A green round ends the step back latched on its watch: the problem it asked about is fixed.
  const isGreen = (w: Watch) => isJudgedPass(w) && w.stepBackTopics && settled.some(s => isSameRun(s, w))
  const ended = (w: Watch): Watch => ({ ...w, stepBackTopics: undefined, stepBackNeeded: undefined })
  live.watches = live.watches.map(w => (isGreen(w) ? ended(w) : w))
  // GitHub's status is read before the retirement check: the read can take seconds, and a load retired
  // meanwhile must not save over the newer one's file afterwards.
  const isIncidentNoted = await noteIncidents($, now)
  // A newer load took over while this poll waited on gh: it settles the watches on its own next poll,
  // so this instance neither saves nor wakes.
  if (await isRetired($)) return logEvent($, 'retired', 'a newer load owns the session: no save, no wake')
  // The two instances poll on their own phases and spend seconds in gh, so the file is read again
  // right before waking: a settlement it already records was sent by the other instance. This
  // instance's record is written before its prompt goes out.
  const recorded = toWake.length > 0 ? await readSaved($) : undefined
  // Each wake is marked pending in the same save that records its outcome; sendHeld sends it.
  const due = toWake.filter(w => !isRecorded(recorded, w) && claimWake(w))
  logWakes($, toWake, due, recorded)
  // Marked by watch and head too: a same-head push made during the reads above replaced the object.
  const isDue = (w: Watch) => due.some(d => isSameRun(d, w))
  // A red wake that asks for a step back latches it in the same save.
  const isStepBack = (w: Watch) => w.outcome === 'failed' && stepBacks.has(`${w.repo}#${w.number}`)
  const latch = (w: Watch) => latchedStepBack(stepBacks.get(`${w.repo}#${w.number}`))
  const marked = (w: Watch): Watch => ({ ...w, wakePending: true, ...(isStepBack(w) ? latch(w) : {}) })
  if (due.length > 0) live.watches = live.watches.map(w => (isDue(w) ? marked(w) : w))
  if (changed || isIncidentNoted || live.isUnsaved || live.watches.some(w => w.wakePending)) await save($)
  if (!live.isTurnRunning) await sendHeld($)
}

// Pending wakes go out from a poll while no turn runs; one that settles mid-turn rides the turn's next
// tool result instead (takeNotes), and what no tool result carried goes out from the first poll after it.
// The mark lives in the saved file, so a reload mid-turn sends it from the new module. Each is checked
// again first: a watch stopped or replaced meanwhile is no longer listed, and a PR merged or closed, or
// one whose head moved on (its new commit has a watch of its own), wakes nothing. Taken from memory in
// one step and saved as sent before any prompt goes out, so no wake goes twice.
const isHeld = (w: Watch) => Boolean(w.wakePending || w.incidentPending)
const asSent = (w: Watch): Watch => (isHeld(w) ? { ...w, wakePending: undefined, incidentPending: undefined } : w)

async function sendHeld($: EngineInterface): Promise<void> {
  if (await isRetired($)) return
  const held = live.watches.filter(isHeld)
  if (held.length === 0) return
  live.watches = live.watches.map(asSent)
  live.generation++
  await save($)
  for (const watch of held) {
    const isGone = await isClosed($, watch.repo, watch.number)
    const head = isGone ? '' : await headOf($, watch.repo, watch.number)
    if (isGone || (head && head !== watch.headSha)) {
      logEvent($, 'wake skipped', isGone ? 'merged or closed' : 'its head moved on', watch)
      continue
    }
    const text = wakeText(watch, await $.clock.now(), await redRoundsOf($, watch))
    // A refused wake (a hook drops the prompt, or the call fails) is marked pending again for the next poll.
    void $.prompt
      .submit({ text })
      .then(
        sent => (sent.drop !== undefined ? `a hook dropped it (${String(sent.drop)})` : undefined),
        (error: unknown) => `the submit failed (${String(error)})`,
      )
      .then(refused => {
        logEvent($, refused ? 'wake refused' : 'wake sent', refused ?? 'prompt submitted', watch)
        return refused ? markPending($, watch) : undefined
      })
      .catch(() => undefined)
  }
}

// Tries per wake: a hook that drops every prompt is not asked again each minute. An incident's early wake
// counts apart from the settlement's, so refusals of the first never cost the second its tries.
const MAX_TRIES = 3
const refusals = new Map<string, number>()
const triesKey = (watch: Watch) => `${watch.outcome ? 'settled' : 'incident'}:${wakeKey(watch)}`

// Saved, not only set in memory: every poll starts from the file. A newer load owns the file once this
// one is retired, so then only the flag is laid on its copy, and that load sends the wake.
async function markPending($: EngineInterface, watch: Watch): Promise<void> {
  const count = (refusals.get(triesKey(watch)) ?? 0) + 1
  refusals.set(triesKey(watch), count)
  if (count >= MAX_TRIES) return logEvent($, 'wake refused', `given up after ${MAX_TRIES} tries`, watch)
  const isSame = (w: Watch) => w.id === watch.id && w.headSha === watch.headSha
  // An incident's note is marked again only while the watch is still unsettled: once it settled, its own
  // wake goes out instead.
  const marked = (w: Watch): Watch =>
    watch.outcome ? { ...w, wakePending: true } : w.outcome ? w : { ...w, incidentPending: true }
  const mark = (list: Watch[]) => list.map(w => (isSame(w) ? marked(w) : w))
  if (await isRetired($)) {
    const saved = await readState($)
    if (saved?.watches) await $.fs.write(await statePath($), JSON.stringify({ ...saved, watches: mark(saved.watches) }))
    return
  }
  live.watches = mark(live.watches)
  live.generation++
  await save($)
}

// Checks that finish while a turn runs reach it on the next tool result, not at the turn's end, with any quiet
// background run's wake. Each is taken from the pending list in one step and saved.
async function takeNotes($: EngineInterface): Promise<string[]> {
  // A newer load may have taken over while the tool ran: the notes and the file are its own.
  if (!live.isTurnRunning || (await isRetired($))) return []
  const due = live.watches.filter(isHeld)
  const runNotes = [...(await takeRunNotes($)), ...(await takeWorkflowNotes($))]
  if (due.length === 0) return runNotes
  for (const w of due) logEvent($, 'wake carried', 'on a tool result of the running turn', w)
  live.watches = live.watches.map(asSent)
  live.generation++
  await save($)
  const now = await $.clock.now()
  const rounds = await readRounds($)
  return [...due.map(w => wakeText(w, now, redStreak(rounds[`${w.repo}#${w.number}`]))), ...runNotes]
}

// A hot reload or a /clear starts over without a session.start: the next hook claims, loads and polls.
// Each hook awaits the same start, so none reads the owner file mid-claim and passes itself on as retired.
function startPolling($: EngineInterface): Promise<void> {
  // Read only after the first await, once the assignment below has run.
  let start: Promise<void> | undefined
  start = live.started ??= (async () => {
    await claimOwner($)
    await sweep($)
    await load($)
    if (live.started === start) armPolling($)
  })().catch(() => undefined)
  return start
}

// Each web lookup the main session ran counts toward the next PR's research and an owed step back.
async function noteWebLookup($: EngineInterface, e: unknown): Promise<void> {
  const topic = lookupTopic(e)
  if (topic === undefined || (await isRetired($))) return
  await noteLookup($, topic)
  if (!live.watches.some(w => w.stepBackTopics)) return
  const counted = (w: Watch): Watch => ({
    ...w, stepBackTopics: withTopic(w.stepBackTopics ?? [], topic, w.stepBackNeeded),
  })
  live.watches = live.watches.map(w => (w.stepBackTopics ? counted(w) : w))
  live.generation++
  await save($)
}

// A /clear moves the session to a new id and stops its timer; a start under way finishes first, under the
// ending id, where retirement is read too (only for an instance that started, the only kind that claimed).
const endSession: Hook<'session.end'> = async ($, e, next) => {
  if (e.reason !== 'clear') return next(e)
  await live.started
  const isRetiredNow = live.started !== undefined && (await isRetired($))
  live.endedId = e.sessionId
  const result = await next(e)
  live.tick?.cancel()
  live.tick = undefined
  if (isRetiredNow) live.isRetiredForGood = true
  else live.started = undefined
  return result
}

// A new interval from the settings file takes over at the next tick of the old one.
function armPolling($: EngineInterface): void {
  const period = live.pollMs
  const tick = $.clock.every(period, async () => {
    if (await isRetired($)) return void tick.cancel()
    if (live.pollMs !== period) {
      tick.cancel()
      armPolling($)
    }
    await Promise.allSettled([
      poll($),
      checkRuns($, live.isTurnRunning),
      checkWorkflowRuns($, () => live.isTurnRunning, live.timeoutMs, live.pollMs),
    ])
  })
  live.tick = tick
}

// The settings file at the session's start, before any tool call: the settings module follows it from
// there. Read here, since an engine handle is never passed into another file.
async function readSettings($: EngineInterface): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const config = (givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))) ?? `${home}/.claude`
  const file = await $.fs.read(`${config}/mods-data/ci-watch/settings.json`.replace(/\\/g, '/')).catch(() => '')
  const manifest = (dir: string) => $.fs.read(`${$.plugin.root}${dir}/plugin.json`)
  applyFile(String(file), String(await manifest('/.claude-plugin').catch(() => manifest('').catch(() => ''))))
}

// Why a shell command waits, or undefined: a commit or push owed a step back or a rebuild, a new PR owed its first
// round's research, or a push of new work to an open PR owed that round's.
async function shellRefusal($: EngineInterface, agentId: unknown, command: string, isPowerShell: boolean) {
  const isHeld = agentId === undefined && isCommitOrPush(command, isPowerShell)
  const steps = isHeld ? commandSteps(command, isPowerShell) : []
  const held = isHeld ? (await owedResearch($, steps, command)) ?? (await owedRebuild($)) : undefined
  const opening = held ?? (await openingRefusal($, agentId, command, isPowerShell))
  return opening ?? (await laterPushRefusal($, agentId, command, isPowerShell, live.watches))
}

// Whether this load is retired, so its hooks pass through; a push or PR it leaves to the newer load is logged.
async function passesOn($: EngineInterface, isWatched: boolean): Promise<boolean> {
  if (!(await isRetired($))) return false
  if (isWatched) logEvent($, 'no watch', 'this load is retired: the newer one watches what the command pushed')
  return true
}

// A push or `gh pr create` that was refused or failed starts no watch, and the log says so.
function unwatched<T>($: EngineInterface, isWatched: boolean, result: T): T {
  if (isWatched) logEvent($, 'no watch', 'the command was refused or failed')
  return result
}

// The settings come from the mod's own file over the loaded options, read again as it changes.
export const register: Register = (on, options) => {
  registerView(on)
  registerRuns(on)
  settings(on, options, values => {
    live.pollMs = Number(values.pollSeconds ?? 30) * 1000
    live.timeoutMs = Number(values.timeoutMinutes ?? 60) * 60_000
  })

  on('ui.press', async ($, e, next) => {
    if (e.plugin !== 'ci-watch' || !e.element.startsWith(STOP_PREFIX)) return next(e)
    // As in tool.call: load the watches first, and leave the press to the live instance after a reload.
    await startPolling($)
    if (await isRetired($)) return next(e)
    await stopWatches($, w => keyOf(w) === e.element.slice(STOP_PREFIX.length), 'stopped on the row')
    return { element: e.element }
  })

  on('session.start', async ($, e, next) => {
    // A settings file that cannot be read never costs the start: the loaded options stand.
    await readSettings($).catch(() => undefined)
    const result = await next(e)
    await startPolling($)
    await $.tool.register({
      name: 'watch',
      description:
        "Watch a pull request's CI checks or a workflow run (`run`) locally, at no usage cost; the session is woken " +
        'once they settle or the run completes. Pushes and `gh pr create` are watched automatically.',
      inputSchema: {
        type: 'object',
        properties: {
          pr: { type: 'number', description: 'PR number. Give this or `run`.' },
          run: { type: 'number', description: 'Workflow run id. Give this or `pr`.' },
          repo: { type: 'string', description: "owner/name; default: the PR's repo, or a run's checkout repo." },
        },
      },
    })
    await $.command.register({ name: 'ci-watch', description: 'PRs and runs watched here', argumentHint: HINT })
    // A new start runs no turn yet, whatever a session that ended mid-turn saved.
    await setTurnRunning($, false)
    return result
  })
  on('session.end', endSession)

  // startPolling first: a freshly loaded instance claims the owner file before any check.
  on('turn.start', async ($, e, next) => {
    await startPolling($)
    // A subagent's turn (2.1.299+) has no main turn.complete after it, so it never marks a turn running.
    if ((e as { agentId?: string }).agentId !== undefined) return next(e)
    if (!(await isRetired($))) await setTurnRunning($, true)
    return next(e)
  })

  // A reload mid-turn ends the turn in the new module: it loads the watches, pending wakes included.
  on('turn.complete', async ($, e, next) => {
    await startPolling($)
    // A subagent's turn ends inside main's or after it: main's turn is not over.
    if (e.agentId !== undefined) return next(e)
    if (await isRetired($)) return next(e)
    await setTurnRunning($, false)
    // What is still pending (no tool result carried it) goes out from the next poll, between turns: a
    // prompt submitted from the turn's own end was seen to vanish.
    return next(e)
  })

  // The other common tools carry a finished watch into the running turn too.
  on('tool.call', { tool: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    await startPolling($)
    if (await isRetired($)) return next(e)
    const isEdit = ['Edit', 'Write', 'NotebookEdit'].includes(String((e as { tool?: unknown }).tool))
    const refusal = e.agentId === undefined && isEdit ? await editRefusal($, e) : undefined
    if (refusal) return { deny: refusal }
    const result = await next(e)
    if (e.agentId !== undefined || 'deny' in result) return result
    const notes = await takeNotes($)
    return notes.length > 0 ? { ...result, context: [...(result.context ?? []), ...notes] } : result
  })

  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const command = String((e as { command?: unknown }).command ?? '')
    const isPowerShell = (e as { tool?: unknown }).tool === 'PowerShell'
    await startPolling($)
    if (await passesOn($, isPushOrPr(command, isPowerShell))) return next(e)
    const refusal = await shellRefusal($, e.agentId, command, isPowerShell)
    if (refusal) return { deny: refusal }
    const [startWorkflowWatch, answered] = [await beforeWorkflowStart($, e, command), await next(e)]
    // A finished watch rides on this result; a subagent's call or a refused one carries none.
    const notes = e.agentId !== undefined || 'deny' in answered ? [] : await takeNotes($)
    const isPlain = 'deny' in answered || notes.length === 0
    const result = isPlain ? answered : { ...answered, context: [...(answered.context ?? []), ...notes] }
    notePushed(e.agentId, command, result.deny === undefined && !result.isError)
    if (result.deny !== undefined || result.isError) return unwatched($, isPushOrPr(command, isPowerShell), result)
    noteOpened(e.agentId, command, isPowerShell, hasOpenedPr(command, isPowerShell, result.result))
    await noteRun($, e, result)
    await startWorkflowWatch(result.result)
    // One command can merge a PR and push or open the next: forget the one, then watch the other.
    const merged = mergedNumber(command, isPowerShell)
    if (merged !== undefined) await forgetMerged($, merged)
    if (isPushOrPr(command, isPowerShell)) await watchPushed($, command, isPowerShell, result.result)
    return result
  })

  on('tool.call', { tool: ['WebSearch', 'WebFetch', 'Agent'] }, async ($, e, next) => {
    await startPolling($)
    const result = await next(e)
    if (!('deny' in result) && !result.isError) await noteWebLookup($, e).then(() => noteRun($, e, result))
    return result
  })
  on('tool.call', { tool: 'mcp__ci-watch__watch' }, async ($, e, next) => {
    await startPolling($)
    if (await isRetired($)) return next(e)
    const input = e as { pr?: unknown; repo?: unknown; run?: unknown }
    if (input.run !== undefined) return watchRunTool($, input)
    const number = Number(input.pr)
    const repo = typeof input.repo === 'string' && input.repo ? input.repo : (await prOfBranch($))?.repo
    if (!Number.isInteger(number) || !repo)
      return { deny: 'ci-watch needs a PR number, and a repo when the branch has no PR.' }
    await startWatch($, repo, number, await headOf($, repo, number), true)
    return { result: `Watching ${repo}#${number}; you will be woken once its checks settle.` }
  })

  // `/ci-watch [help | settings | stop | phone]`; with no argument, the watched PRs. An unknown verb gets the help.
  on('command.run', { command: 'ci-watch' }, async ($, e, next) => {
    // Typed with no word over Remote Control (the phone, the web, Desktop viewing a CLI session), where no
    // row draws: the bare command answers with the phone text.
    const verb = e.args.trim() || (e.origin?.kind === 'bridge' ? 'phone' : '')
    if (/^rounds\b/.test(verb)) return { text: await roundsCommand($, verb) }
    if (!['', 'settings', 'stop', 'phone'].includes(verb)) return { text: HELP }
    if (verb === 'settings') {
      await $.ui.open({ id: SETTINGS_PANE, title: 'CI watch settings', focus: true })
      return { text: 'Opened the ci-watch settings.' }
    }
    await startPolling($)
    if (await isRetired($)) return next(e)
    if (verb === 'stop') {
      await stopWatches($, () => true, '/ci-watch stop')
      await stopWorkflowWatches($)
      return { text: 'Stopped watching every PR and workflow run in this session.' }
    }
    // The row's own words, so the command and the row never disagree; the phone also gets each check.
    const watches = (await roundsLookup($))(live.watches)
    const runs = await workflowWatchLines($)
    const none = watches.length + runs.length === 0 ? ['No PR or run is being watched.'] : []
    if (verb === 'phone')
      return { text: [...none, ...watches.map(phoneText), ...runs, '/ci-watch help for more'].join('\n') }
    if (none.length > 0) return { text: none[0] }
    return { text: [...watches.map(w => `${summary(w).text} (${w.repo})`), ...runs].join('\n') }
  })
}
