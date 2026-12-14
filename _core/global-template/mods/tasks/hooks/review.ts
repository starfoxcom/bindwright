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

// The one shape whose commit folder is certain: steps joined by `&&` only, so a failed step stops the rest;
// before the commit, only `cd` steps and `git add`, which change no repo, so the folder's repo when the
// commit runs is the one read before the command; the commit a plain `git commit` with at most one `-C`;
// after it, git steps that make no commit. Anything else (another join, grouping, redirection, a
// background `&`, `pushd` and its undo, an assignment, git's own repo options, an alias, a step that
// writes files) leaves the folder unknown.
const FOLDER_BREAKERS = /\|\||[;|\n(){}<>]|(?<!&)&(?!&)/
const PATH = String.raw`("[^"]+"|'[^']+'|[^\s"']+)`
// Each shell's own folder change: PowerShell takes `cd` and its aliases in any case; a POSIX shell takes
// only `cd` as written, since any other name there may be a program that moves nothing.
const POWERSHELL_CD_STEP = new RegExp(String.raw`^(?:cd|chdir|Set-Location|sl)\s+(?:-Path\s+)?${PATH}$`, 'di')
const POSIX_CD_STEP = new RegExp(String.raw`^cd\s+${PATH}$`, 'd')
// A path that is not one name per segment: the shell drops `x/..` as text where git follows a symlinked
// `x` first, and a doubled separator or a `.` segment would hide a kernel folder from the prefix test.
const UNNORMALIZED_PATH = /[/\\]{2}|(?:^|[/\\])\.\.?(?:[/\\]|$)/
const BEFORE_SUBCOMMANDS = new Set(['add'])
const AFTER_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'show', 'push'])
const COMMIT_STEP = new RegExp(String.raw`^git(?:\.exe)?(?:\s+-C\s+${PATH})?\s+commit(?![\w-])`, 'd')
// A path no shell expands before git reads it: the portable filename characters, `/`, a space inside
// quotes and a drive's colon, so no `~`, glob or other expansion; PowerShell also takes `\` as a separator.
const POSIX_PATH = /^[\w./ :-]+$/
const POWERSHELL_PATH = /^[\w./\\ :-]+$/
// Git Bash hands a native program a root path that names a drive (/c, /c/Users) as that drive (c:/Users).
const GIT_BASH_DRIVE = /^\/([a-zA-Z])(?:\/|$)/
// The only folders read are fully qualified ones, which no earlier step or current drive can change: on
// Windows a drive and a separator (C:/x), elsewhere a path from the root (/x). Drive-relative (C:x),
// drive-less (\x) and relative paths leave the folder unknown.
const WINDOWS_QUALIFIED = /^[a-zA-Z]:[/\\]/
const POSIX_QUALIFIED = /^\//
// Kernel folders whose links each process resolves for itself (/proc/self/cwd), so the mod's read and the
// shell's commit can reach different folders from the same text. A link made by an earlier call that leads
// into one of them is past what a check of the command's text can see.
const PROCESS_RELATIVE = /^\/(?:proc|dev|sys)(?:\/|$)/

// The folder a pattern's first group captured (the pattern carries the `d` flag), read from the original
// command at the same place as the masked step that starts at `offset`, as the program it reaches reads
// it, or null unless that is a fully qualified path no shell changes first.
function folderAt(
  command: string,
  match: RegExpExecArray,
  offset: number,
  isWindows: boolean,
  isPowerShell: boolean,
): string | null {
  const [start, end] = match.indices![1]!
  const path = command.slice(offset + start, offset + end).replace(/^["']|["']$/g, '')
  // Off Windows a `\` is a separator to PowerShell but a name character to git, so only Windows takes it.
  if (!(isPowerShell && isWindows ? POWERSHELL_PATH : POSIX_PATH).test(path) || UNNORMALIZED_PATH.test(path)) {
    return null
  }
  if (!isWindows) return POSIX_QUALIFIED.test(path) && !PROCESS_RELATIVE.test(path) ? path : null
  const folder = isPowerShell ? path : path.replace(GIT_BASH_DRIVE, '$1:/')
  return WINDOWS_QUALIFIED.test(folder) ? folder : null
}

// The `&&` steps of a masked command, each trimmed, with where it starts in the command.
function andSteps(masked: string): { text: string; at: number }[] {
  const steps: { text: string; at: number }[] = []
  let at = 0
  for (const part of masked.split('&&')) {
    const lead = part.length - part.trimStart().length
    steps.push({ text: part.trim(), at: at + lead })
    at += part.length + 2
  }
  return steps
}

/** The folder the one commit of a shell command runs in, from the `cd` steps before it and its `-C`;
 * undefined means the shell's own folder. null whenever that is not certain: several commits, which may
 * land in different repos, or any shape but the one above, so the gate covers the commit. */
export function commitFolder(command: string, isWindows: boolean, isPowerShell = false): string | null | undefined {
  const masked = maskCommand(command, isPowerShell)
  const commits = [...masked.matchAll(COMMITS)].length
  if (commits === 0) return undefined
  if (commits > 1 || RAW_BREAKERS.test(command) || FOLDER_BREAKERS.test(masked)) return null
  const cdStep = isPowerShell ? POWERSHELL_CD_STEP : POSIX_CD_STEP
  const steps = andSteps(masked)
  const at = steps.findIndex(step => COMMIT_STEP.test(step.text))
  if (at < 0 || !steps.slice(at + 1).every(step => isGitStep(step.text, AFTER_SUBCOMMANDS))) return null
  let folder: string | undefined
  for (const step of steps.slice(0, at)) {
    const cd = cdStep.exec(step.text)
    if (cd) {
      const reached = folderAt(command, cd, step.at, isWindows, isPowerShell)
      if (reached === null) return null
      folder = reached
    } else if (!isGitStep(step.text, BEFORE_SUBCOMMANDS)) {
      return null
    }
  }
  // A fully qualified `-C` on the commit names its folder whatever the `cd` steps reached.
  const commit = COMMIT_STEP.exec(steps[at]!.text)!
  return commit[1] ? folderAt(command, commit, steps[at]!.at, isWindows, isPowerShell) : folder
}

// Whether a step is `git <subcommand>`, with no option before the subcommand, for one of `subcommands`.
function isGitStep(step: string, subcommands: Set<string>): boolean {
  return subcommands.has(GIT_STEP.exec(step)?.[1] ?? '')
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
