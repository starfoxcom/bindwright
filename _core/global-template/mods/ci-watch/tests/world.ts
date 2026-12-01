import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

import { STATUS_SCRIPT } from '../hooks/incident'
import { MKDIR_SCRIPT, SWEEP_SCRIPT } from '../hooks/register'

// For a test of dozens of fake-clock polls: a slow runner can take past the default 5 s.
export const LONG = { timeoutMs: 15_000 }

// The engine beneath ci-watch in its tests: gh, the state files, the clock and the session's prompts.
export type Seen = {
  prompts: string[]
  files: Map<string, string>
  bucket: string
  /** Extra check rows beside `build`. */
  rows: { name: string; bucket: string }[]
  /** Reads see the written files (default: no file can be read). */
  isReadable: boolean
  /** Runs inside each `gh pr checks` call: another instance acting while this one waits on gh. */
  duringChecks?: () => unknown
  /** Runs inside a read of the state file, after the text was read. */
  duringStateRead?: () => unknown
  /** Runs inside each folder make, before it returns (the owner claim makes its folder first). */
  duringMkdir?: () => unknown
  /** The newest review gate run's state on the head, as the checks API answers it; unset, that read fails. */
  gateState?: string
  /** The PR's bot comments: when each was posted (after the push by default) and its body. */
  comments?: { at?: string; body: string }[]
  /** The titles of the deep workflow's runs in progress, however early they were created (none by default). */
  deepRuns?: string[]
  /** When the PR was renamed, each time (none by default). */
  renamedAt?: string[]
  /** The repo's deep workflow file (one that marks its reviews by default). */
  deepWorkflow?: string
  /** `gh pr checks` fails (network, auth) with nothing on stdout. */
  isChecksDown?: boolean
  /** Folder makes, file writes and reads of the rounds file, in order. */
  order: string[]
  /** Every write fails (a folder that cannot be made). */
  isWriteDown?: boolean
  /** What `gh pr view --json state` reports. */
  prState: string
  /** The PR of the branch a push names (7 by default), and PRs GitHub reports merged whatever `prState` says. */
  branchPr?: number
  // The shell's folder (C:/session by default); per folder, the branch checked out (feature/x without one),
  // the commits its history holds (every one without an entry) and the local branches that hold the red
  // PR's work (feature/x without an entry).
  cwd?: string
  checkedOut?: Record<string, string>
  history?: Record<string, string[]>
  redRefs?: Record<string, string>
  // The folders that are shallow clones (none without an entry).
  shallow?: string[]
  /** The PR's commits `gh pr view` lists, oldest first (two without an entry). */
  prCommits?: string[]
  // Per folder, what `git config --null --list` prints (one plain setting without an entry).
  gitConfig?: Record<string, string>
  // Whether git's output comes back cut at the engine's limit, its exit code still 0.
  isGitCut?: boolean
  isGitDown?: boolean
  // HEAD is detached: `symbolic-ref` exits non-zero.
  isDetached?: boolean
  // The tree of each commit GitHub's git data reports, by id (the default tree for every commit without an entry).
  trees?: Record<string, string>
  // The tree `merge-tree --write-tree` writes (the default tree); a conflict makes it exit 1, and a clone that
  // lacks the trees exits 128.
  mergeTree?: string
  isMergeConflict?: boolean
  isCloneLacking?: boolean
  // The commit ids GitHub reports for origin's protected branches, by name (main and develop by default), and
  // whether that read fails. The read must name the repo origin points at, so a read of another repo fails.
  protectedShas?: Record<string, string>
  isProtectedDown?: boolean
  // GitHub's compare of each base id with the branch's tip: the commits the tip has and the base lacks, each as
  // its id then its parents' ids (the cascade's by default). A base without an entry fails the compare.
  compares?: Record<string, string[][]>
  // The compare's total is one larger than the commits it lists.
  isCompareCut?: boolean
  // The tip GitHub reports for the branch (HEAD_SHA by default), and whether GitHub has no such branch.
  headSha?: string
  isHeadMissing?: boolean
  // Every git call's words, in order, so a test can tell which reads happened.
  gitCalls: string[]
  // Every command the Bash tool ran, in order.
  ranCommands: string[]
  // The URL `git remote get-url origin` prints (https://github.com/o/r.git by default).
  originUrl?: string
  // The branches whose active rules require a pull request (main and develop by default), and whether those
  // rule reads fail.
  prRuleBranches?: string[]
  isRulesDown?: boolean
  mergedPrs?: number[]
  /** The head commit `gh pr view` reports (default `a1`). */
  head?: string
  /** Whether `gh pr view` reports the PR mergeable (default `MERGEABLE`). */
  mergeable?: string
  /** The mod's manifest, read as any plugin.json (default: none). */
  manifest?: string
  /** `gh pr checks` calls so far: one per watch per poll. */
  checksRead: number
  /** What githubstatus.com answers (default: nothing), and how often it was read. */
  status?: string
  statusReads: number
  /** Runs inside each status read: something else acting while the mod waits on GitHub. */
  duringStatus?: () => unknown
  /** How many prompts a hook drops before one enters. */
  refusals?: number
  /** Each slash command registered, with its argument hint. */
  commands: { name: string; argumentHint?: string }[]
  /** Every gh call's words. */
  ghCalls: string[]
  /** The session id: a /clear moves it on. */
  session: string
  /** How many workflows GitHub lists for the repo (default 1). */
  workflows?: number
  /** The PR has no check at all: `gh pr checks` says so on stderr and exits non-zero. */
  isCheckless?: boolean
  /** What a shell or Agent call answers instead of an empty result: a background start's record and text. */
  toolAnswer?: { result: object; text: string }
  /** Each file's size as `fs.stat` reports it; a file without an entry cannot be read. */
  sizes: Map<string, number>
  /** Runs inside each `fs.stat`, before it answers: something else acting while a run is measured. */
  duringStat?: () => unknown
}

// The head's first gate run starts at the test clock's zero.
const GATE_STARTED = '1970-01-01T00:00:00Z'
export const PR_TITLE = 'fix(x): mend the thing'
// Commit ids, as GitHub reports them (full 40-digit hex): origin's branches, the branch's tip, the cascade's
// merge of develop and main, the commit main has and develop lacks and the reverse, and an own plain commit.
export const MAIN_SHA = '1'.repeat(40)
export const DEVELOP_SHA = '2'.repeat(40)
export const SCRATCH_SHA = '3'.repeat(40)
export const HEAD_SHA = '4'.repeat(40)
export const MERGE_SHA = '7'.repeat(40)
export const MAIN_ONLY_SHA = '5'.repeat(40)
export const DEVELOP_ONLY_SHA = '6'.repeat(40)
export const OWN_SHA = '8'.repeat(40)
// The tree every commit holds unless a test sets another.
export const TREE = 'a'.repeat(40)

/** GitHub's compares of a cascade: each gated base lists the merge and the commit the other base lacks. */
export function cascadeCompares(): Record<string, string[][]> {
  return {
    [DEVELOP_SHA]: [[MERGE_SHA, DEVELOP_SHA, MAIN_SHA], [MAIN_ONLY_SHA, MAIN_SHA]],
    [MAIN_SHA]: [[MERGE_SHA, DEVELOP_SHA, MAIN_SHA], [DEVELOP_ONLY_SHA, DEVELOP_SHA]],
  }
}

/** GitHub's compares of a branch with one plain commit of its own beside the cascade's merge (the default). */
export function ownCompares(): Record<string, string[][]> {
  return {
    [DEVELOP_SHA]: [[MERGE_SHA, DEVELOP_SHA, MAIN_SHA], [MAIN_ONLY_SHA, MAIN_SHA], [OWN_SHA, MAIN_ONLY_SHA]],
    [MAIN_SHA]: [[MERGE_SHA, DEVELOP_SHA, MAIN_SHA], [DEVELOP_ONLY_SHA, DEVELOP_SHA], [OWN_SHA, MAIN_ONLY_SHA]],
  }
}
const MARKING_DEEP_WORKFLOW = 'mark="<!-- deep-run: $GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT review -->"\n'

/** The answer to a gh API call the review check makes, or `undefined` for any other call. */
function reviewAnswer(seen: Seen, args: string): string | undefined {
  if (args.includes('/check-runs')) return `${seen.gateState}\t${GATE_STARTED}\n`
  if (args.includes('/comments')) {
    const rows = (seen.comments ?? []).map(({ at, body }) => ['Bot', at ?? '2999-01-01T00:00:00Z', body])
    return rows.map(row => `${JSON.stringify(row)}\n`).join('')
  }
  if (args.includes('/contents/')) return seen.deepWorkflow ?? MARKING_DEEP_WORKFLOW
  // Every deep run in `deepRuns` is in progress, so only that status's query lists them.
  if (args.includes('/runs?')) {
    return args.includes('status=in_progress') ? (seen.deepRuns ?? []).map(title => `${title}\n`).join('') : ''
  }
  if (args.includes('/events?')) return (seen.renamedAt ?? []).map(at => `${at}\n`).join('')
  if (args.includes('--json title')) return `${PR_TITLE}\n`
  return undefined
}

export function world(on: On) {
  const seen: Seen = {
    prompts: [],
    files: new Map(),
    bucket: 'pending',
    rows: [],
    isReadable: false,
    order: [],
    prState: 'OPEN',
    commands: [],
    checksRead: 0,
    statusReads: 0,
    ghCalls: [],
    gitCalls: [],
    ranCommands: [],
    session: 's1',
    sizes: new Map(),
  }
  const clock = mock.clock(on, { now: 1_000 })
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  on('session.id', () => ({ value: seen.session }))
  on('session.cwd', () => ({ value: seen.cwd ?? 'C:/session' }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__ci-watch__${e.name}` } }))
  on('command.register', ($, e) => {
    seen.commands.push({ name: e.name, argumentHint: e.argumentHint })
    return { value: { command: e.name } as never }
  })
  on('fs.write', ($, e) => {
    if (seen.isWriteDown) throw new Error('ENOENT')
    seen.files.set(e.path.replaceAll('\\', '/'), e.text)
    seen.order.push(`write ${e.path.replaceAll('\\', '/')}`)
    return { value: undefined }
  })
  on('fs.read', async ($, e) => {
    const path = e.path.replaceAll('\\', '/')
    if (path.endsWith('/plugin.json') && seen.manifest !== undefined) return { value: seen.manifest }
    if (path.endsWith('/rounds.json')) seen.order.push(`read ${path}`)
    const text = seen.isReadable ? seen.files.get(path) : undefined
    if (text === undefined) throw new Error('ENOENT')
    // The read already holds the old text when the change lands.
    if (path.endsWith('.json')) await seen.duringStateRead?.()
    return { value: text }
  })
  on('process.run', async ($, e) => {
    const args = e.argv.join(' ')
    if (e.argv[2] === MKDIR_SCRIPT) {
      seen.order.push(`mkdir ${e.argv[3]}`)
      await seen.duringMkdir?.()
    }
    if (e.argv[1]?.endsWith(`/${SWEEP_SCRIPT}`)) seen.order.push(`sweep ${e.argv.slice(2).join(' ')}`)
    if (e.argv[2] === STATUS_SCRIPT) {
      seen.statusReads++
      await seen.duringStatus?.()
      const stdout = seen.status ?? ''
      return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const folderAt = e.argv.indexOf('-C')
    if (e.argv[0] === 'git' && folderAt > 0) return { value: gitAnswer(seen, e.argv.slice(folderAt + 1)) }
    if (e.argv[0] === 'gh') seen.ghCalls.push(args)
    if (args.includes('pr checks')) seen.checksRead++
    if (args.includes('pr checks')) await seen.duringChecks?.()
    const repoRead = repoAnswer(seen, args)
    if (repoRead !== undefined) return { value: repoRead }
    if (args.includes('pr checks') && (seen.isChecksDown || seen.isCheckless)) {
      return {
        value: {
          exitCode: 1,
          stdout: '',
          stderr: seen.isChecksDown
            ? 'error connecting to api.github.com'
            : "no checks reported on the 'feature/x' branch",
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      }
    }
    const named = /--repo (\S+)/.exec(args)?.[1]
    const repo = named ?? 'o/r'
    if (args.includes('/check-runs') && seen.gateState === undefined) {
      const down = { exitCode: 1, stdout: '', stderr: 'HTTP 502' }
      return { value: { ...down, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const stdout = args.includes('pr checks')
      ? JSON.stringify([{ name: 'build', bucket: seen.bucket }, ...seen.rows])
      : (reviewAnswer(seen, args) ??
        (args.includes('/actions/workflows')
          ? String(seen.workflows ?? 1)
          : prView(seen, repo, Number(/pr view (\d+)/.exec(args)?.[1] ?? seen.branchPr ?? 7))))
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.submit', ($, e) => {
    if (seen.refusals) {
      seen.refusals--
      return { drop: 'refused' }
    }
    seen.prompts.push(e.text)
    return { text: e.text }
  })
  // `gh pr create` prints the new PR's URL on a line of its own. A dry run opens none: it echoes the PR
  // it would open, body included, and this body links an earlier PR on a line of its own.
  const answer = (_: unknown, e: object) => {
    if (seen.toolAnswer !== undefined) return seen.toolAnswer as never
    const command = (e as { command?: string }).command ?? ''
    if (command !== '') seen.ranCommands.push(command)
    const isCreate = command.includes('pr create')
    const preview = 'Would have created a Pull Request with:\nbody:\nhttps://github.com/o/r/pull/1420\n'
    const stdout = !isCreate ? ''
      : command.includes('--dry-run') ? preview
        : `https://github.com/o/r/pull/${seen.branchPr ?? 7}\n`
    return { result: { stdout, stderr: '', interrupted: false } as never }
  }
  on('tool.call', { tool: ['Bash', 'PowerShell', 'Agent', 'TaskStop'] }, answer)
  on('fs.stat', async ($, e) => {
    await seen.duringStat?.()
    const size = seen.sizes.get(e.path.replaceAll('\\', '/'))
    if (size === undefined) throw new Error('ENOENT')
    return { value: { size } as never }
  })
  // The engine's own band beneath the plugins: empty.
  on('ui.render', () => ({ type: 'Box', children: [] }) as never)
  return { seen, clock }
}

function prView(seen: Seen, repo: string, number: number): string {
  const state = seen.mergedPrs?.includes(number) ? 'MERGED' : seen.prState
  const url = `https://github.com/${repo}/pull/${number}`
  const commits = (seen.prCommits ?? ['c0ffee0', 'a1a1a1a']).map(oid => ({ oid }))
  const mergeable = seen.mergeable ?? 'MERGEABLE'
  const head = seen.head ?? 'a1'
  return JSON.stringify({ number, url, headRefOid: head, headRefName: 'feature/x', commits, state, mergeable })
}

// A branch's rules read, as its jq prints the count of pull request rules: one for a branch that requires one.
function ruleAnswer(seen: Seen, args: string) {
  const branch = decodeURIComponent(/rules\/branches\/(\S+)/.exec(args)?.[1] ?? '')
  const count = (seen.prRuleBranches ?? ['main', 'develop']).includes(branch) ? 1 : 0
  const up = { exitCode: 0, stdout: `${count}\n`, stderr: '' }
  const answer = seen.isRulesDown ? { exitCode: 1, stdout: '', stderr: 'HTTP 502' } : up
  return { ...answer, isStdoutTruncated: false, isStderrTruncated: false }
}

// The owner and repo of a github.com URL in the forms git prints for origin (https, ssh:// or scp-style).
function repoOf(url = 'https://github.com/o/r.git'): string {
  const match = /([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url)
  return match ? `${match[1]}/${match[2]}` : ''
}

// The answer to a read of origin's repo on GitHub, or undefined for any other gh call.
function repoAnswer(seen: Seen, args: string) {
  if (args.includes('branches?protected=true')) return protectedAnswer(seen, args)
  if (args.includes('rules/branches/')) return ruleAnswer(seen, args)
  if (args.includes('/compare/')) return compareAnswer(seen, args)
  if (args.includes('/git/commits/')) return treeAnswer(seen, args)
  if (args.includes('/branches/')) return headAnswer(seen, args)
  return undefined
}

// The answer of a gh call: its output, or a failure with nothing on stdout.
function ghAnswer(isOk: boolean, stdout: string) {
  const exitCode = isOk ? 0 : 1
  const stderr = isOk ? '' : 'HTTP 404'
  return { exitCode, stdout: isOk ? stdout : '', stderr, isStdoutTruncated: false, isStderrTruncated: false }
}

// The tip GitHub reports for the branch in the path. Only origin's repo has branches; a missing one fails.
function headAnswer(seen: Seen, args: string) {
  const isOwnRepo = args.includes(`repos/${repoOf(seen.originUrl)}/branches/`)
  return ghAnswer(!seen.isHeadMissing && isOwnRepo, `${seen.headSha ?? HEAD_SHA}\n`)
}

// GitHub's compare of a base with the branch's tip: the commit list as the jq prints it (total, then each commit
// with its parents), or the merge base's tree. A base without a compare, or a tip the tests do not set, fails.
function compareAnswer(seen: Seen, args: string) {
  const pair = /compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})/.exec(args)
  if (!pair) return ghAnswer(false, '')
  const [, base = '', tip = ''] = pair
  if (args.includes('merge_base_commit')) return ghAnswer(true, `${TREE}\n`)
  const rows = (seen.compares ?? ownCompares())[base]
  if (rows === undefined || tip !== (seen.headSha ?? HEAD_SHA)) return ghAnswer(false, '')
  const total = rows.length + (seen.isCompareCut === true ? 1 : 0)
  return ghAnswer(true, [`${total} ${rows.length}`, ...rows.map(row => row.join(' '))].join('\n') + '\n')
}

// The tree GitHub's git data reports for the commit in the path: the default tree, or one a test sets.
function treeAnswer(seen: Seen, args: string) {
  const sha = /git\/commits\/([0-9a-f]{40})/.exec(args)?.[1]
  return sha === undefined ? ghAnswer(false, '') : ghAnswer(true, `${seen.trees?.[sha] ?? TREE}\n`)
}

// GitHub's list of the repo's protected branches with each one's commit id, as the exemption from the first
// round's research reads it. The read answers only for the repo origin points at, so a read of any other path fails.
function protectedAnswer(seen: Seen, args: string) {
  const shas = seen.protectedShas ?? { main: MAIN_SHA, develop: DEVELOP_SHA }
  const isOwnRepo = args.includes(`repos/${repoOf(seen.originUrl)}/branches?protected=true`)
  const lines = Object.entries(shas).map(([name, sha]) => `${name} ${sha}\n`).join('')
  const up = { exitCode: 0, stdout: lines, stderr: '' }
  const answer = seen.isProtectedDown || !isOwnRepo ? { exitCode: 1, stdout: '', stderr: 'HTTP 502' } : up
  return { ...answer, isStdoutTruncated: false, isStderrTruncated: false }
}

// git in a folder, as the hold asks it: the branch checked out, whether the clone is shallow, whether the
// history holds one of the red PR's commits, the local branches that hold its work, and the config. It also
// answers a new PR's check with the symbolic ref, the origin URL and the merge of trees, and nothing about history.
function gitAnswer(seen: Seen, [folder = '', ...args]: readonly string[]) {
  const answer = (exitCode: number, stdout = '') =>
    ({ exitCode, stdout, stderr: '', isStdoutTruncated: seen.isGitCut === true, isStderrTruncated: false })
  seen.gitCalls.push(args.join(' '))
  if (seen.isGitDown) return answer(128)
  const [verb] = args
  if (verb === 'rev-parse') return answer(0, `${seen.shallow?.includes(folder) === true}\n`)
  if (verb === 'merge-tree') {
    if (seen.isCloneLacking) return answer(128)
    return answer(seen.isMergeConflict ? 1 : 0, `${seen.mergeTree ?? TREE}\n`)
  }
  if (verb === 'remote') return answer(0, `${seen.originUrl ?? 'https://github.com/o/r.git'}\n`)
  if (verb === 'symbolic-ref') {
    return seen.isDetached ? answer(1) : answer(0, `${seen.checkedOut?.[folder] ?? 'feature/x'}\n`)
  }
  const held = seen.history?.[folder]
  if (verb === 'merge-base') return answer(held === undefined || held.includes(args[2] ?? '') ? 0 : 1)
  if (verb === 'for-each-ref') return answer(0, `${seen.redRefs?.[folder] ?? 'refs/heads/feature/x'}\n`)
  if (verb === 'config') return answer(0, seen.gitConfig?.[folder] ?? 'core.bare\nfalse\0')
  return answer(0, `${seen.checkedOut?.[folder] ?? 'feature/x'}\n`)
}

// The test runner has timers; the mod sandbox's types do not list them.
declare function setTimeout(callback: () => void, ms: number): unknown

/** A short real wait: room for other work to go ahead (a bound, never what a test waits on to pass). */
export function moment(ms = 100): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
