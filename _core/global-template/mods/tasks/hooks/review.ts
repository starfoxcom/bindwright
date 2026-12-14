import type { Mirror, MirrorTask } from './mirror'
import { inProgress, openTasks } from './mirror'
import { maskCommand } from './shellmask'

// A commit lands a code change, so it waits until the task list changed since the last commit (an amend of
// this session's own commit excepted), while more than one task is in progress, and while a hold has gone
// unchecked too long; the first file edit after a change names the task it belongs to. Reading or listing
// the tasks is no change.

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])
// `git commit` as a command, after any of git's own options (`git -C dir commit`, `git -c k=v commit`),
// matched on the masked command (`shellmask.ts`), so message text never counts, and on the whole
// subcommand word, so `git commit-tree` is not a commit. A `--name` option is read one way only, so a
// long run of them cannot make the match backtrack.
const GIT_OPTS = String.raw`(?:\s+(?:-[Cc]\s+\S+|--[\w-]+(?:=\S+)?|-(?!-|[Cc](?:\s|$))[\w-]+(?:=\S+)?))*`
const COMMIT = new RegExp(String.raw`(?:^|[\s;&|({])git(?:\.exe)?${GIT_OPTS}\s+commit(?![\w-])`)
// `--amend` among that commit's own words: once a commit landed this session, an amend replaces it.
const AMEND = new RegExp(String.raw`${COMMIT.source}[^;&|\n]*\s--amend(?![\w-])`, 'g')
const COMMITS = new RegExp(COMMIT.source, 'g')
// The one command shape whose commit HEAD in the session's folder shows: `git <subcommand>` steps joined
// by `;`, `&&`, `||`, `|` or a new line, each subcommand one that moves no HEAD but `commit`'s. A `$` or
// backtick anywhere, quoted text included (PowerShell runs a quoted `$(...)` in the caller's scope), grouping,
// redirection, a background `&` or an option before a subcommand breaks the shape, since each can move
// HEAD, commit in another repo or commit after the call returns.
const STEP_SUBCOMMANDS = new Set(['add', 'commit', 'diff', 'log', 'mv', 'restore', 'rm', 'show', 'status'])
const RAW_BREAKERS = /[$`]/
const SHAPE_BREAKERS = /[(){}<>]|(?<!&)&(?!&)/
const STEP_JOINS = /&&|\|\||[;|\n]/
const GIT_STEP = /^git(?:\.exe)?\s+([a-z][\w-]*)(?:\s|$)/
// The characters of a task's description shown when a commit waits; the rest is one TaskGet away.
const SHOWN = 160
// How long a hold stands before a commit asks for it again, since what it waits on may have happened.
export const HOLD_RECHECK_MS = 6 * 60 * 60 * 1000

const state = { isListChanged: false, isEditNoted: false, hasCommitted: false }

export function isCommit(command: string, isPowerShell = false): boolean {
  return COMMIT.test(maskCommand(command, isPowerShell))
}

/** Whether every commit the command runs amends the last one, which needs no new change to the list
 * when that one landed this session. */
export function isAmend(command: string, isPowerShell = false): boolean {
  const masked = maskCommand(command, isPowerShell)
  const amends = [...masked.matchAll(AMEND)].length
  return amends > 0 && amends === [...masked.matchAll(COMMITS)].length
}

/** Whether the command is only plain git steps, so that while it runs only its commits move HEAD, and
 * only in the repo of the folder the session's shell is in. */
export function isPlainGitSequence(command: string, isPowerShell = false): boolean {
  if (RAW_BREAKERS.test(command)) return false
  const masked = maskCommand(command, isPowerShell)
  if (SHAPE_BREAKERS.test(masked)) return false
  const steps = masked.split(STEP_JOINS).map(step => step.trim()).filter(step => step !== '')
  return steps.every(step => STEP_SUBCOMMANDS.has(GIT_STEP.exec(step)?.[1] ?? ''))
}

// `git -C <dir>` on a step, and the `cd` / `Set-Location` / `Push-Location` / `pushd` steps before a commit.
// Mods cannot import each other, so these mirror ci-watch's `targetFolder`, on the commit pattern.
const GIT_C = /\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/
const CD = /(?:^|[;&|\n]\s*)(?:cd|Set-Location|Push-Location|pushd)\s+(?:-Path\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)/g
const ABSOLUTE = /^(?:[a-zA-Z]:|[/\\~])/

// A folder as a process on this system reads it: on Windows a Git Bash path (/c/Users/...) becomes C:/Users/....
function systemPath(path: string, isWindows: boolean): string {
  return isWindows ? path.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:') : path
}

// The path a pattern's last group captured, read from the original command at the same place as the masked one.
function pathAt(command: string, match: RegExpExecArray, offset: number, isWindows: boolean): string {
  const at = offset + (match.index ?? 0) + match[0].length - match[1]!.length
  return systemPath(command.slice(at, at + match[1]!.length).replace(/^["']|["']$/g, ''), isWindows)
}

// An absolute step replaces the folder before it; a relative one extends it.
function joinFolder(folder: string | undefined, step: string): string {
  return folder === undefined || ABSOLUTE.test(step) ? step : `${folder}/${step}`
}

/** The folder the one commit of a shell command runs in, from its `git -C` or the `cd` steps before it;
 * undefined means the shell's own folder. null when the command holds several commits, which may land in
 * different repos, so the gate covers them all. */
export function commitFolder(command: string, isWindows: boolean, isPowerShell = false): string | null | undefined {
  const masked = maskCommand(command, isPowerShell)
  if ([...masked.matchAll(COMMITS)].length > 1) return null
  const commit = COMMIT.exec(masked)
  if (!commit) return undefined
  let folder: string | undefined
  for (const step of masked.slice(0, commit.index).matchAll(CD)) {
    folder = joinFolder(folder, pathAt(command, step, 0, isWindows))
  }
  // A `-C` on the commit is relative to the folder the `cd` steps reached.
  const gitC = GIT_C.exec(commit[0])
  return gitC ? joinFolder(folder, pathAt(command, gitC, commit.index, isWindows)) : folder
}

/** A task call changed the list: the next commit may go, and the next edit is noted again. */
export function noteListChanged(): void {
  state.isListChanged = true
  state.isEditNoted = false
}

/** The session ended (a /clear goes on in this process): the next session starts with its commit held. */
export function resetReview(): void {
  state.isListChanged = false
  state.isEditNoted = false
  state.hasCommitted = false
}

/** A commit landed: the one after it waits for the next change to the list. */
export function noteCommitted(): void {
  state.isListChanged = false
  state.hasCommitted = true
}

function line(task: MirrorTask): string {
  const where = task.hold ? `on hold, waits on: ${task.hold}` : task.status.replace('_', ' ')
  const text = task.description ?? ''
  const about = text ? ` ${text.slice(0, SHOWN)}${text.length > SHOWN ? '...' : ''}` : ''
  return `- #${task.id} "${task.subject}" (${where}).${about}`
}

function unchangedNote(open: MirrorTask[]): string {
  return (
    '[tasks] Update the task list before this commit: put what the commit does on the task it belongs to ' +
    '(TaskUpdate its description or status, or TaskCreate one; mcp__tasks__taskmod_update and _create where ' +
    'those stand in), then check that each open task below still ' +
    'says what is true now and fix any that does not. The commit goes through once the list has changed.\n' +
    (open.length > 0 ? open.map(line).join('\n') : '- (no open tasks)')
  )
}

function overlapNote(running: MirrorTask[]): string {
  return (
    `[tasks] ${running.length} tasks are in progress, and only the one being worked on may be: before this ` +
    'commit, complete each other one, set it back to pending, or put it on hold with what it waits on.\n' +
    running.map(line).join('\n')
  )
}

function staleHoldNote(stale: MirrorTask[]): string {
  return (
    '[tasks] These holds were last checked over 6 hours ago, so what they wait on may have happened. Before ' +
    'this commit, check each one: set its hold again (TaskUpdate metadata {"hold": "..."}, or ' +
    'mcp__tasks__taskmod_update where it stands in) when it still ' +
    'holds, in words that say what is true now, start or reopen the task when it no longer waits, or complete ' +
    'it when it is done.\n' +
    stale.map(line).join('\n')
  )
}

/** Why a commit waits, with the tasks to fix, or undefined when it may go. `now` is the clock in ms. */
export function commitRefusal(mirror: Mirror, now: number, isAmending = false): string | undefined {
  const open = openTasks(mirror)
  const running = inProgress(mirror)
  const stale = open.filter(task => task.hold && now - (task.holdCheckedAt ?? 0) > HOLD_RECHECK_MS)
  const notes = [
    state.isListChanged || (isAmending && state.hasCommitted) ? undefined : unchangedNote(open),
    running.length > 1 ? overlapNote(running) : undefined,
    stale.length > 0 ? staleHoldNote(stale) : undefined,
  ].filter(note => note !== undefined)
  return notes.length > 0 ? notes.join('\n\n') : undefined
}

/** The note for the first file edit since the list last changed, or undefined after it. */
export function editNote(mirror: Mirror): string | undefined {
  if (state.isEditNoted) return undefined
  state.isEditNoted = true
  const running = openTasks(mirror).find(task => task.status === 'in_progress' && !task.hold)
  return running
    ? `[tasks] Code changed: record it on #${running.id} "${running.subject}" if it belongs there, or on the ` +
        'task it does belong to, before the next commit.'
    : '[tasks] Code changed with no task in progress: start or create the task it belongs to before the next commit.'
}
