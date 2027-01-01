import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

import { LOG_SCRIPT } from '../hooks/events'
import { STATUS_SCRIPT } from '../hooks/incident'
import { MKDIR_SCRIPT, SWEEP_SCRIPT } from '../hooks/register'

// For a test of dozens of fake-clock polls: a slow runner can take past the default 5 s.
export const LONG = { timeoutMs: 15_000 }

// The engine beneath ci-watch in its tests: gh, the state files, the clock and the session's prompts.
/** A file GitHub's compare lists: a modified path, a rename's new and old paths, or a path with its patch. */
export type CompareFile = string | [string, string] | { path: string; status?: string; patch?: string }

/** The id GitHub gives the blob a path holds at HEAD_SHA, as its compare and contents API both name it. */
export const blobOf = (path: string) => `blob:${path}`

/** A line of git's raw diff: `mode` is the file's mode after the change (default: a regular file's). */
type RawFile = { path: string; status: 'A' | 'M' | 'D' | 'T'; mode?: string; text: string }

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
  /** Runs inside each `gh run view` call: a command that lands while a poll waits on gh. */
  duringRunView?: () => unknown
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
  /** The event log's lines, in the order they were written. */
  events: string[]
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
  // The tree of each commit GitHub's git data reports, by id (the default tree for every commit without an entry).
  trees?: Record<string, string>
  // `merge-tree --write-tree` writes the default tree; a conflict makes it exit 1, and a clone that lacks the trees
  // exits 128.
  isMergeConflict?: boolean
  isCloneLacking?: boolean
  // The commit ids GitHub reports for REPO's protected branches, by name (main and develop by default), and whether
  // that read fails.
  protectedShas?: Record<string, string>
  isProtectedDown?: boolean
  // GitHub's compare of each base id with the branch's tip: the commits the tip has and the base lacks, each as
  // its id then its parents' ids (the cascade's by default). A base without an entry fails the compare.
  compares?: Record<string, string[][]>
  // The compare's total is one larger than the commits it lists.
  isCompareCut?: boolean
  // GitHub has no such branch (it reports HEAD_SHA as the tip otherwise).
  isHeadMissing?: boolean
  // The tips GitHub reports by branch name (HEAD_SHA for a branch without an entry).
  branchTips?: Record<string, string>
  // GitHub's compare of the base's tip with the head's as an update's file list reads it: the compare's status, how
  // far the head is behind, and the paths it lists. Unset, that compare fails.
  // A renamed file is its new path, then its old one.
  fileCompare?: { status: string; behindBy: number; files: CompareFile[] }
  // The text of .github/review-gate.yml at each commit id, beside the gate's script and workflow (none of them without
  // an entry), whether the `.github` listing that finds them fails, whether the commit has no `.github` folder, and
  // whether the script or the settings file is missing.
  gateSettings?: Record<string, string>
  isGateSettingsDown?: boolean
  isGithubFolderMissing?: boolean
  isGateScriptMissing?: boolean
  isGateSettingsMissing?: boolean
  /** The files each pick of patches by name asked for. */
  patchPicks?: string[][]
  // The helper pin's version and the bind record GitHub holds at each commit id; a commit without one has no file.
  pins?: Record<string, string>
  records?: Record<string, { version: string; paths: string[]; texts?: Record<string, string> }>
  /** Whether the `.bindwright` folder listing fails, as a GitHub outage would. */
  isBindwrightFolderDown?: boolean
  /** The whole helper.json at each commit id, for the read that takes it as JSON (a commit without one has none). */
  pinDocs?: Record<string, unknown>
  /** What each held-back file's exact text is in the bind record at each commit id, by path. */
  held?: Record<string, Record<string, string>>
  /** Each file's text at HEAD_SHA, read through the contents API as its decoded JSON string. */
  headFiles?: Record<string, string | { text: string; servedFrom: string }>
  /** The marketplace document at each commit id, for the raw read through `tojson` (a commit without one has none). */
  marketplaces?: Record<string, unknown>
  /**
   * The published releases of the upstream repo by version, each with its assets' digests (null for none). A draft
   * or prerelease is flagged. Unset, every release read fails.
   */
  releases?: Record<string, { draft?: boolean; prerelease?: boolean; assets: Record<string, string | null> }>
  /** The newest published release of the upstream repo: its tag and the text of its files. Unset, its read fails. */
  latestRelease?: { tag: string; files: Record<string, string> }
  /** Each file's text at a commit that is not the head, by commit id and path, read as its decoded JSON string. */
  baseFiles?: Record<string, Record<string, string>>
  /** Each file's hunks between two local commits, by path, for the diff that names one file. */
  localPatches?: Record<string, string>
  // Every git call's words, in order, so a test can tell which reads happened.
  gitCalls: string[]
  // The lines `git config --get-regexp` prints for a `merge.<name>.driver` (none by default), and the clone's info
  // attributes file (none by default), or one that exists and cannot be read.
  mergeDriverConfig?: string
  infoAttributes?: string
  isInfoUnreadable?: boolean
  // Whether the git folder, or the info folder within it, cannot be listed, and the names they list as stored on a
  // file system that ignores case (`info` and `attributes` when the file exists, by default).
  isGitDirUnlistable?: boolean
  isInfoUnlistable?: boolean
  infoNames?: { gitDir: string[]; info: string[] }
  // A gate a `gh pr create` waits on before it answers, so a test can run another call while it is in flight, and
  // whether a create is waiting on it.
  createGate?: Promise<void>
  isCreateWaiting?: boolean
  // The environment merge-tree last ran with.
  mergeEnv?: Record<string, string>
  // The branches whose active rules require a pull request (main and develop by default), and whether those
  // rule reads fail.
  prRuleBranches?: string[]
  isRulesDown?: boolean
  // Each branch with classic protection, and whether its read prints that the protection counts as requiring a
  // pull request. A branch not named here has none, and its read fails as GitHub's 404 does.
  classicProtection?: Record<string, boolean>
  mergedPrs?: number[]
  /**
   * The PR's own diff git prints from where each tip leaves the base, by tip: the head `gh pr view` reports or a
   * local ref a push sends (OWN_WORK for a tip without an entry). A tip set to null is a commit the clone lacks.
   * `merge-base` answers the base it is given, the tip GitHub reports for the PR's base branch, `develop`.
   */
  ownWork?: Record<string, string | null>
  /** The own diff git prints at no context lines, by tip (ownWork's answer for a tip without an entry). */
  bareWork?: Record<string, string>
  /** The diffs git printed, each as where it starts and its tip (`fork..tip`). */
  diffRanges?: string[]
  /**
   * What `git push --dry-run --porcelain` prints, or null when git fails. By default it updates, on REPO, the branch
   * the push names after its remote, else the one checked out in the folder. A forced update (`+`) reads as rejected
   * unless the push gives a force option, and an answer with a `!` line exits 1, as git does for a push the remote
   * would reject.
   */
  dryRun?: string | null
  /** The words of each dry run, from `push` on. */
  dryRuns?: string[]
  /** The environment the plugin reads, which a test may change after the world starts. */
  env: Record<string, string>
  /** The push URLs of each remote `git remote get-url --push --all` prints, by folder and remote name. */
  pushUrls?: Record<string, Record<string, string[]>>
  /** What `git rev-list --parents` lists of the clone: the commits no gated branch holds (unset: git fails). */
  localCommits?: string[][]
  /** The commit of each branch `git rev-parse --verify` finds, by folder and branch name. */
  cloneTips?: Record<string, Record<string, string>>
  /** The remote each folder's config names for its checked-out branch: a remote's name, an address of its own,
   *  or null with no branch checked out. */
  pushRemote?: Record<string, string | null>
  /** The files the commit being pushed changes past the PR's base, as git's raw diff lists them in this clone. */
  pushedFiles?: RawFile[]
  /** The files the push itself changes past the PR's head (default: `pushedFiles`). */
  pushChanges?: RawFile[]
  /** The files the PR changes at its head on GitHub, before the push (default: none). */
  shownFiles?: RawFile[]
  /** The bind record the commit being pushed holds in this clone: its version, and the text it keeps for each path. */
  pushedRecord?: { version: string; files: Record<string, string> }
  /** The folders `git` finds in no repository, or in one it cannot open, by what it prints for each. */
  gitErrors?: Record<string, string>
  /** The PR's head repo `gh pr view` reports (REPO by default): a fork's for a PR from one. */
  headRepo?: string
  /** What GitHub reports as a repo's name now, by the name asked for (the same name without an entry). */
  renamedRepos?: Record<string, string>
  /** What `git version` prints (2.56.0 by default). */
  gitVersion?: string
  /** What `git patch-id` prints instead of the ID of the diff it read. */
  patchIdOut?: string
  /** The head commit `gh pr view` reports (default `a1`). */
  head?: string
  /** Whether `gh pr view` reports the PR mergeable (default `MERGEABLE`). */
  mergeable?: string
  /** The mod's manifest, read as any plugin.json (default: none). */
  manifest?: string
  /** When the build check finished, as GitHub reports it (default: no time). */
  buildDoneAt?: string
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
  /** Runs while a shell or Agent call runs, before it answers: what changes while the command runs. */
  duringTool?: () => void
  /** The runs `gh run view` reports, by id: the fields it prints. */
  runs?: Record<
    string,
    {
      status: string
      conclusion?: string
      name?: string
      url?: string
      attempt?: number
      startedAt?: string
      jobs?: object[]
    }
  >
  /** The repo `gh repo view` names for the checkout, as its git remotes give it; unset, the call fails. */
  checkoutRepo?: string
  /** gh refuses every `gh run list`, as it does for a token that cannot read Actions. */
  isRunListRefused?: boolean
  /** The runs `gh run list --branch` reports, by branch or tag. */
  runList?: Record<string, { databaseId: number; createdAt: string; workflowName: string }[]>
  /** Where each link leads, by its path, or null for one whose end cannot be read. */
  links?: Record<string, string | null>
  /** Each file's size as `fs.stat` reports it; a file without an entry cannot be read. */
  sizes: Map<string, number>
  /**
   * Runs inside each `fs.stat` but the owner file's, before it answers: something else acting while a run is
   * measured, never while an entry check reads the owner.
   */
  duringStat?: () => unknown
  /**
   * Each file's version, as Claude Code 2.1.334 and later reports it: set it to have `fs.stat` answer a
   * version and a write with `ifVersion` land only at that version (0: only while absent). Every write that
   * lands moves it on.
   */
  versions?: Map<string, number>
  /** Runs inside each owner file read, after the text is read: another load claiming meanwhile. */
  duringOwnerRead?: () => unknown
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
const OWN_SHA = '8'.repeat(40)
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
    events: [],
    prState: 'OPEN',
    commands: [],
    checksRead: 0,
    statusReads: 0,
    ghCalls: [],
    gitCalls: [],
    session: 's1',
    sizes: new Map(),
    env: { USERPROFILE: 'C:/Users/me' },
  }
  const clock = mock.clock(on, { now: 1_000 })
  // Read at each call, unlike mock.env's copy, so a test can set a variable once the world runs.
  on('env.get', ($, e) => ({ value: seen.env[e.name] }))
  on('session.id', () => ({ value: seen.session }))
  on('session.cwd', () => ({ value: seen.cwd ?? 'C:/session' }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__ci-watch__${e.name}` } }))
  on('command.register', ($, e) => {
    seen.commands.push({ name: e.name, argumentHint: e.argumentHint })
    return { value: { command: e.name } as never }
  })
  fakeWritesAndStats(on, seen)
  on('fs.read', async ($, e) => {
    const path = e.path.replaceAll('\\', '/')
    if (path === INFO_ATTRIBUTES && seen.isInfoUnreadable) throw new Error('EACCES')
    if (path === INFO_ATTRIBUTES && seen.infoAttributes !== undefined) return { value: seen.infoAttributes }
    if (path.endsWith('/plugin.json') && seen.manifest !== undefined) return { value: seen.manifest }
    if (path.endsWith('/rounds.json')) seen.order.push(`read ${path}`)
    const text = seen.isReadable ? seen.files.get(path) : undefined
    if (text === undefined) throw new Error('ENOENT')
    // The read already holds the old text when the change lands.
    if (path.endsWith('.json')) await seen.duringStateRead?.()
    if (path.endsWith('.owner')) await seen.duringOwnerRead?.()
    return { value: text }
  })
  on('process.run', async ($, e) => {
    const args = e.argv.join(' ')
    if (e.argv[2] === LOG_SCRIPT) return { value: logAnswer(seen, e.argv) }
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
    if (e.argv[0] === 'git' && folderAt > 0) {
      return { value: gitAnswer(seen, e.argv.slice(folderAt + 1), e.init?.env, e.init?.stdin) }
    }
    if (e.argv[0] === 'gh') seen.ghCalls.push(args)
    if (args.includes('pr checks')) seen.checksRead++
    await duringOf(seen, args)?.()
    const repoRead = repoOrRunAnswer(seen, args)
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
      ? JSON.stringify([{ name: 'build', bucket: seen.bucket, completedAt: seen.buildDoneAt }, ...seen.rows])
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
  const answer = async (_: unknown, e: object) => {
    seen.duringTool?.()
    if (seen.toolAnswer !== undefined) return seen.toolAnswer as never
    const command = (e as { command?: string }).command ?? ''
    const isCreate = command.includes('pr create')
    if (isCreate && seen.createGate !== undefined) {
      seen.isCreateWaiting = true
      await seen.createGate
    }
    const preview = 'Would have created a Pull Request with:\nbody:\nhttps://github.com/o/r/pull/1420\n'
    const stdout = !isCreate ? ''
      : command.includes('--dry-run') ? preview
        : `https://github.com/o/r/pull/${seen.branchPr ?? 7}\n`
    return { result: { stdout, stderr: '', interrupted: false } as never }
  }
  on('tool.call', { tool: ['Bash', 'PowerShell', 'Agent', 'TaskStop'] }, answer)
  // The git folder always exists; the info folder exists when the test gives it attributes, and lists them.
  on('fs.list', ($, e) => {
    const folder = e.path.replaceAll('\\', '/').replace(/\/$/, '')
    if (folder === GIT_DIR && seen.isGitDirUnlistable) throw new Error('EACCES')
    if (folder === INFO_FOLDER && seen.isInfoUnlistable) throw new Error('EACCES')
    const inFolder = [...seen.files.keys()].filter(file => file.startsWith(`${folder}/`))
    const names = inFolder.map(file => file.slice(folder.length + 1))
    const stored = seen.infoNames ?? (seen.infoAttributes === undefined ? undefined : INFO_NAMES)
    if (folder === GIT_DIR) names.push(...(stored?.gitDir ?? []))
    if (folder === INFO_FOLDER) names.push(...(stored?.info ?? []))
    const direct = names.filter(name => !name.includes('/'))
    if (direct.length === 0 && folder !== GIT_DIR) throw new Error('ENOENT')
    return { value: direct.map(name => ({ name, kind: 'file', size: 0, mtimeMs: 0, isLink: false })) as never }
  })
  // The engine's own band beneath the plugins: empty.
  on('ui.render', () => ({ type: 'Box', children: [] }) as never)
  return { seen, clock }
}

// A line written to the event log (`node -e <script> <file> <line> <max bytes>`), kept in order.
function logAnswer(seen: Seen, argv: readonly string[]) {
  seen.events.push(argv[4] ?? '')
  return { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
}

// File writes and stats, with the version a build from 2.1.334 keeps per file when `versions` is set.
function fakeWritesAndStats(on: On, seen: Seen): void {
  on('fs.write', ($, e) => {
    if (seen.isWriteDown) throw new Error('ENOENT')
    const path = e.path.replaceAll('\\', '/')
    const standing = seen.files.has(path) ? (seen.versions?.get(path) ?? 1) : 0
    const isConditional = seen.versions !== undefined && e.ifVersion !== undefined
    if (isConditional && e.ifVersion !== standing) return { value: { isSet: false, version: standing } as never }
    seen.files.set(path, e.text)
    seen.versions?.set(path, standing + 1)
    seen.order.push(`write ${path}`)
    return { value: (isConditional ? { isSet: true, version: standing + 1 } : undefined) as never }
  })
  on('fs.stat', async ($, e) => {
    const path = e.path.replaceAll('\\', '/')
    if (!path.endsWith('.owner')) await seen.duringStat?.()
    const realPath = seen.links?.[path]
    if (realPath === null) return { value: { kind: 'other', size: 0, mtimeMs: 1, isLink: true } }
    if (realPath !== undefined) return { value: { kind: 'file', size: 1, mtimeMs: 1, isLink: true, realPath } }
    if (seen.versions && seen.files.has(path)) {
      return { value: { size: seen.sizes.get(path) ?? 0, version: seen.versions.get(path) ?? 1 } as never }
    }
    const size = seen.sizes.get(path)
    if (size === undefined) throw new Error('ENOENT')
    return { value: { size } as never }
  })
}

function prView(seen: Seen, repo: string, number: number): string {
  const state = seen.mergedPrs?.includes(number) ? 'MERGED' : seen.prState
  const url = `https://github.com/${repo}/pull/${number}`
  const commits = (seen.prCommits ?? ['c0ffee0', 'a1a1a1a']).map(oid => ({ oid }))
  const mergeable = seen.mergeable ?? 'MERGEABLE'
  const head = seen.head ?? 'a1'
  const baseRefName = 'develop'
  const [owner, name] = (seen.headRepo ?? REPO).split('/')
  const heads = { headRefName: 'feature/x', headRepository: { name }, headRepositoryOwner: { login: owner } }
  const view = { number, url, headRefOid: head, baseRefName, ...heads, commits, state, mergeable }
  return JSON.stringify(view)
}

// A branch's rules read, as its jq prints the count of pull request rules: one for a branch that requires one.
function ruleAnswer(seen: Seen, args: string) {
  const branch = decodeURIComponent(/rules\/branches\/(\S+)/.exec(args)?.[1] ?? '')
  const count = (seen.prRuleBranches ?? ['main', 'develop']).includes(branch) ? 1 : 0
  const up = { exitCode: 0, stdout: `${count}\n`, stderr: '' }
  const answer = seen.isRulesDown ? { exitCode: 1, stdout: '', stderr: 'HTTP 502' } : up
  return { ...answer, isStdoutTruncated: false, isStderrTruncated: false }
}

// A branch's classic protection read, as its jq prints whether that protection counts as requiring a pull request.
function classicAnswer(seen: Seen, args: string) {
  const branch = decodeURIComponent(/branches\/(\S+)\/protection/.exec(args)?.[1] ?? '')
  const counts = seen.classicProtection?.[branch]
  return counts === undefined ? ghAnswer(false, '') : ghAnswer(true, `${counts}\n`)
}

// The repo every GitHub read below names: the one a `gh pr create --repo` in these tests names.
export const REPO = 'o/r'
// The upstream repo whose releases a helper pin names.
const UPSTREAM = 'starfoxcom/bindwright'
const isOwnRepo = (args: string) => args.includes(`repos/${REPO}/`)
// A file read through the contents API for its decoded JSON string: the form a file's text at the head comes in.
const isHeadTextRead = (args: string) => args.includes('@base64d') && /\/contents\/[^\s?]+\?ref=/.test(args)

// The answer to a read of REPO's data on GitHub, or undefined for any other gh call. A read of another repo, or of
// a path with no rule here, fails, as the real service does.
function repoAnswer(seen: Seen, args: string) {
  const asked = /api repos\/([^/\s]+\/[^/\s]+) --jq \.full_name/.exec(args)?.[1]
  if (asked !== undefined) return ghAnswer(true, `${seen.renamedRepos?.[asked] ?? asked}\n`)
  if (args.includes(`repos/${UPSTREAM}/releases/tags/`)) return releaseAnswer(seen, args)
  if (args.includes(`repos/${UPSTREAM}/`)) return latestReleaseAnswer(seen, args)
  const isRead = /branches\?protected=true|rules\/branches\/|\/compare\/|\/git\/(?:commits|blobs|trees)\/|\/branches\//
    .test(args)
  const isHeadText = isHeadTextRead(args)
  const isFileRead = /\/contents\/\.(?:bindwright[/?]|claude-plugin\/)/.test(args)
  if (!isRead && !isHeadText && !isFileRead) return undefined
  if (!isOwnRepo(args)) return ghAnswer(false, '')
  if (args.includes('branches?protected=true')) return protectedAnswer(seen)
  if (args.includes('rules/branches/')) return ruleAnswer(seen, args)
  if (/\/branches\/\S+\/protection /.test(args)) return classicAnswer(seen, args)
  if (args.includes('/compare/')) return compareAnswer(seen, args)
  if (args.includes('/git/commits/')) return treeAnswer(seen, args)
  if (/\/git\/(?:trees|blobs)\//.test(args)) return gateSettingsAnswer(seen, args)
  if (isHeadText) return headTextAnswer(seen, args)
  if (args.includes('/contents/.claude-plugin/marketplace.json?')) return marketplaceAnswer(seen, args)
  if (args.includes('/contents/.bindwright?')) return bindwrightFolderAnswer(seen, args)
  if (args.includes('/contents/')) return bindwrightFileAnswer(seen, args)
  return headAnswer(seen, args)
}

// A file under .bindwright/ at a commit, as its jq prints it: the helper's version or whole document, or the record's
// version, paths or held texts. Without the raw media type GitHub answers with the file's metadata, which holds
// neither, so the jq prints an empty line. A commit without the file fails.
function bindwrightFileAnswer(seen: Seen, args: string) {
  const match = /contents\/\.bindwright\/(helper|pristine)\.json\?ref=([0-9a-f]{40})/.exec(args)
  if (!match) return ghAnswer(false, '')
  const [, file = '', sha = ''] = match
  const text = file === 'helper' ? helperAnswer(seen, sha, args) : recordAnswer(seen, sha, args)
  if (text === undefined) return ghAnswer(false, '')
  return ghAnswer(true, args.includes('Accept: application/vnd.github.raw') ? `${text}\n` : '\n')
}

// A value as gh's jq prints it through `tojson`: compact, with every object's keys sorted.
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(',')}]`
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${sortedJson(item)}`).join(',')}}`
}

// The marketplace file at a commit, read raw through `tojson`. Any other read, and a commit without one, fails.
function marketplaceAnswer(seen: Seen, args: string) {
  const sha = /marketplace\.json\?ref=([0-9a-f]{40})/.exec(args)?.[1] ?? ''
  const doc = seen.marketplaces?.[sha]
  const isRead = args.includes('Accept: application/vnd.github.raw') && args.includes('tojson')
  return doc === undefined || !isRead ? ghAnswer(false, '') : ghAnswer(true, `${sortedJson(doc)}\n`)
}

// The `.bindwright` folder at a commit, as the jq that counts its helper.json prints it: 1 when the commit has a pin,
// else 0. A commit with neither a pin nor a record has no folder, and any other jq fails.
function bindwrightFolderAnswer(seen: Seen, args: string) {
  const sha = /contents\/\.bindwright\?ref=([0-9a-f]{40})/.exec(args)?.[1] ?? ''
  const hasPin = seen.pins?.[sha] !== undefined || seen.pinDocs?.[sha] !== undefined
  const hasFolder = hasPin || seen.records?.[sha] !== undefined
  const isAnswered = hasFolder && seen.isBindwrightFolderDown !== true
  if (!isAnswered || !args.includes('select(.name == "helper.json")')) return ghAnswer(false, '')
  return ghAnswer(true, hasPin ? '1\n' : '0\n')
}

// The helper pin's version at a commit; any other jq fails. The head's whole pin comes through the head file read.
function helperAnswer(seen: Seen, sha: string, args: string): string | undefined {
  return args.includes('tojson') ? undefined : seen.pins?.[sha]
}

// The bind record at a commit: its version, its paths one JSON string a line, the text it keeps for the path the jq
// names (null, as jq prints a missing key, where it keeps none), or what it holds back.
function recordAnswer(seen: Seen, sha: string, args: string): string | undefined {
  if (args.includes('.held')) return heldAnswer(seen, sha, args)
  const record = seen.records?.[sha]
  if (record === undefined) return undefined
  if (args.includes('keys[]')) return record.paths.map(path => JSON.stringify(path)).join('\n')
  const quoted = /\.files\[("(?:[^"\\]|\\.)*")\] \| tojson/.exec(args)?.[1]
  if (quoted !== undefined) {
    const text = Object.entries(record.texts ?? {}).find(([name]) => name === JSON.parse(quoted))?.[1]
    return text === undefined ? 'null' : JSON.stringify(text)
  }
  return record.version
}

// What the record holds back at a commit: the held paths one JSON string a line, or the text of the path the jq names
// as one JSON string. A commit with neither a record nor held files has no file.
function heldAnswer(seen: Seen, sha: string, args: string): string | undefined {
  if (seen.records?.[sha] === undefined && seen.held?.[sha] === undefined) return undefined
  const texts = seen.held?.[sha] ?? {}
  if (args.includes('keys[]')) return Object.keys(texts).map(path => JSON.stringify(path)).join('\n')
  const quoted = /\.held\[("(?:[^"\\]|\\.)*")\]/.exec(args)?.[1]
  const path = quoted === undefined ? undefined : (JSON.parse(quoted) as string)
  const text = Object.entries(texts).find(([name]) => name === path)?.[1]
  return text === undefined ? undefined : JSON.stringify(text)
}

// A file at HEAD_SHA as the contents API gives it decoded: the id of the blob it served and its text, as one JSON row.
// A file served from another blob (as a symlink to a file in the repo is) names that blob. The raw media type is
// never answered, so a read that asks for it fails, as GitHub's metadata answer holds no text.
function headTextAnswer(seen: Seen, args: string) {
  const match = /contents\/([^\s?]+)\?ref=([0-9a-f]{40})/.exec(args)
  const path = decodeURIComponent(match?.[1] ?? '')
  const baseText = seen.baseFiles?.[match?.[2] ?? '']?.[path]
  if (baseText !== undefined) return servedAnswer(args, path, baseText)
  const pinDoc = path === '.bindwright/helper.json' ? seen.pinDocs?.[HEAD_SHA] : undefined
  const file = seen.headFiles?.[path] ?? (pinDoc === undefined ? undefined : JSON.stringify(pinDoc))
  if (!match || match[2] !== HEAD_SHA || file === undefined) return ghAnswer(false, '')
  const { text, servedFrom = path } = typeof file === 'string' ? { text: file } : file
  return servedAnswer(args, servedFrom, text)
}

// The blob id and text of one file as the contents API's JSON row; a read of any other form fails.
function servedAnswer(args: string, path: string, text: string) {
  const isJsonForm = args.includes('.encoding == "base64"') && args.includes('[.sha, (.content | @base64d)] | tojson')
  const isRaw = args.includes('Accept: application/vnd.github.raw')
  return ghAnswer(isJsonForm && !isRaw, `${JSON.stringify([blobOf(path), text])}\n`)
}

// The newest release's tag, or one of its files at that tag. Any other read of the upstream repo fails.
function latestReleaseAnswer(seen: Seen, args: string) {
  const { tag, files } = seen.latestRelease ?? { tag: '', files: {} }
  if (args.includes('/releases/latest --jq .tag_name')) return ghAnswer(tag !== '', `${tag}\n`)
  const [, path = '', ref] = /contents\/([^\s?]+)\?ref=(\S+)/.exec(args) ?? []
  const text = files[decodeURIComponent(path)]
  return text === undefined || ref !== tag ? ghAnswer(false, '') : servedAnswer(args, path, text)
}

// A published release of the upstream repo, as its jq prints the header and each asset's name and digest. Any tag the
// test does not set, and a jq other than the header's, fails, as GitHub's 404 does.
function releaseAnswer(seen: Seen, args: string) {
  const version = /releases\/tags\/v(\d+\.\d+\.\d+)(?=\s|$)/.exec(args)?.[1]
  const release = version === undefined ? undefined : seen.releases?.[version]
  if (version === undefined || release === undefined || !args.includes('.draft')) return ghAnswer(false, '')
  const header = `${release.draft === true} ${release.prerelease === true} v${version}`
  const rows = Object.entries(release.assets).map(([name, digest]) => JSON.stringify([name, digest]))
  return ghAnswer(true, [header, ...rows].join('\n') + '\n')
}

// The gate's files at a commit, as their jq prints them: the root tree's `.github` tree id (the commit id reversed,
// empty while `isGithubFolderMissing`), that tree's gate files as `path id` lines (all three beside each `gateSettings`
// entry, less the ones marked missing), then the settings blob's text decoded. Any other jq fails, as does the
// `.github` listing while `isGateSettingsDown`.
function gateSettingsAnswer(seen: Seen, args: string) {
  const tree = /git\/trees\/([0-9a-f]{40})(\?recursive=1)? /.exec(args)
  if (tree?.[2] === undefined && tree?.[1] !== undefined) {
    const isListing = args.includes('select(.path == ".github" and .type == "tree") | .sha')
    return ghAnswer(isListing, seen.isGithubFolderMissing ? '' : `${[...tree[1]].reverse().join('')}\n`)
  }
  if (tree?.[1] !== undefined) {
    const commit = [...tree[1]].reverse().join('')
    const isListing = args.includes('select(.path == "scripts/review_gate.py" or .path == "review-gate.yml"')
    const files = seen.gateSettings?.[commit] === undefined ? [] : [
      ...(seen.isGateScriptMissing ? [] : [`scripts/review_gate.py script${commit}`]),
      ...(seen.isGateSettingsMissing ? [] : [`review-gate.yml blob${commit}`]),
      `workflows/claude-code-review.yml workflow${commit}`,
    ]
    return ghAnswer(isListing && !seen.isGateSettingsDown, files.map(line => `${line}\n`).join(''))
  }
  const text = seen.gateSettings?.[/git\/blobs\/blob([0-9a-f]{40})/.exec(args)?.[1] ?? '']
  return ghAnswer(text !== undefined && args.includes('@base64d'), `${text}\n`)
}

// The test's hook for the gh call being answered: another actor moving while a poll waits on gh.
const duringOf = (seen: Seen, args: string) =>
  args.includes('pr checks') ? seen.duringChecks : args.includes('run view') ? seen.duringRunView : undefined

// The answer of a gh call: its output, or a failure with nothing on stdout.
function ghAnswer(isOk: boolean, stdout: string) {
  const exitCode = isOk ? 0 : 1
  const stderr = isOk ? '' : 'HTTP 404'
  return { exitCode, stdout: isOk ? stdout : '', stderr, isStdoutTruncated: false, isStderrTruncated: false }
}

// `gh run view <id>` and `gh run list --branch <ref>` answer what the test set; any other run call is refused.
function runAnswer(seen: Seen, args: string) {
  const id = /run view (\d+)/.exec(args)?.[1]
  if (id !== undefined) {
    const run = seen.runs?.[id]
    return ghAnswer(run !== undefined, run === undefined ? '' : `${JSON.stringify(run)}\n`)
  }
  const branch = /--branch (\S+)/.exec(args)?.[1]
  if (args.includes('run list') && branch !== undefined && seen.isRunListRefused !== true) {
    return ghAnswer(true, `${JSON.stringify(seen.runList?.[branch] ?? [])}\n`)
  }
  return ghAnswer(false, '')
}

// The answers for `gh run` calls and the checkout's own repo; any other repo call gets repoAnswer's.
function repoOrRunAnswer(seen: Seen, args: string) {
  if (args.startsWith('gh repo view --json nameWithOwner')) {
    return ghAnswer(seen.checkoutRepo !== undefined, `${seen.checkoutRepo ?? ''}\n`)
  }
  return args.startsWith('gh run ') ? runAnswer(seen, args) : repoAnswer(seen, args)
}

// The tip GitHub reports for the branch in the path. A branch GitHub does not have fails.
function headAnswer(seen: Seen, args: string) {
  const branch = decodeURIComponent(/\/branches\/([^\s?]+)/.exec(args)?.[1] ?? '')
  return ghAnswer(!seen.isHeadMissing, `${seen.branchTips?.[branch] ?? HEAD_SHA}\n`)
}

// GitHub's compare of a base with the branch's tip: the commit list as the jq prints it (total, then each commit
// with its parents), or the merge base's tree. A base without a compare, or a tip the tests do not set, fails.
function compareAnswer(seen: Seen, args: string) {
  const pair = /compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})/.exec(args)
  if (!pair) return ghAnswer(false, '')
  const [, base = '', tip = ''] = pair
  if (args.includes('merge_base_commit')) return ghAnswer(true, `${TREE}\n`)
  if (args.includes('.files')) return fileCompareAnswer(seen, tip, args)
  const rows = (seen.compares ?? ownCompares())[base]
  if (rows === undefined || tip !== HEAD_SHA) return ghAnswer(false, '')
  const total = rows.length + (seen.isCompareCut === true ? 1 : 0)
  return ghAnswer(true, [`${total} ${rows.length}`, ...rows.map(row => row.join(' '))].join('\n') + '\n')
}

// The compare's files as its jq asks for them. A list: status, how far behind and the count, then each file as a JSON
// object of its paths (a rename's old path second) and its status. A pick of files by name: each named file's name
// and patch, null where GitHub shows none. Unset, or a tip the tests do not set, fails, as does any other jq.
function fileCompareAnswer(seen: Seen, tip: string, args: string) {
  const compare = seen.fileCompare
  if (compare === undefined || tip !== HEAD_SHA) return ghAnswer(false, '')
  const files = compare.files.map(file => {
    if (typeof file === 'string') return { paths: [file], status: 'modified', patch: null }
    if (Array.isArray(file)) return { paths: file, status: 'renamed', patch: null }
    return { paths: [file.path], status: file.status ?? 'modified', patch: file.patch ?? null }
  })
  if (args.includes('select(')) {
    const picked = files.filter(file => args.includes(`.filename == ${JSON.stringify(file.paths[0])}`))
    seen.patchPicks = [...(seen.patchPicks ?? []), picked.map(file => file.paths[0]!)]
    return ghAnswer(true, picked.map(file => `${JSON.stringify([file.paths[0], file.patch])}\n`).join(''))
  }
  if (!args.includes('previous_filename') || !args.includes('status')) return ghAnswer(false, '')
  const header = `${compare.status} ${compare.behindBy} ${compare.files.length}`
  const rows = files.map(({ paths, status }) =>
    JSON.stringify(args.includes('status, sha}') ? { paths, status, sha: blobOf(paths[0]!) } : { paths, status }),
  )
  return ghAnswer(true, [header, ...rows].join('\n') + '\n')
}

// The tree GitHub's git data reports for the commit in the path: the default tree, or one a test sets.
function treeAnswer(seen: Seen, args: string) {
  const sha = /git\/commits\/([0-9a-f]{40})/.exec(args)?.[1]
  return sha === undefined ? ghAnswer(false, '') : ghAnswer(true, `${seen.trees?.[sha] ?? TREE}\n`)
}

// GitHub's protected branches of REPO, each with its commit id.
function protectedAnswer(seen: Seen) {
  const shas = seen.protectedShas ?? { main: MAIN_SHA, develop: DEVELOP_SHA }
  const lines = Object.entries(shas).map(([name, sha]) => `${name} ${sha}\n`).join('')
  return seen.isProtectedDown ? ghAnswer(false, '') : ghAnswer(true, lines)
}

// The words from the subcommand on: `gitIn` puts its global options (`-c <setting>`, `--attr-source=<tree>`) first.
function subcommandOf(args: readonly string[]): readonly string[] {
  let at = 0
  while (args[at] === '-c' || args[at]?.startsWith('--attr-source=')) at += args[at] === '-c' ? 2 : 1
  return args.slice(at)
}

// git in a folder, as the hold asks it: the branch checked out, whether the clone is shallow, the local branches
// that hold the red PR's work, and the config. It also answers a new PR's check: the clone's info folder, the merge
// drivers configured, and the trees merge-tree rebuilds, and nothing about history.
export const GIT_DIR = 'C:/repo/.git'
const INFO_FOLDER = `${GIT_DIR}/info`
const INFO_ATTRIBUTES = `${INFO_FOLDER}/attributes`
const INFO_NAMES = { gitDir: ['info'], info: ['attributes'] }

// A 40-digit hex ID that follows the text, as git's patch ID follows the diff.
function patchIdOf(text: string): string {
  let hash = 0
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash.toString(16).padStart(40, '0')
}

/** The own diff every tip shows unless a test sets another. */
export const OWN_WORK = 'diff --git a/x.ts b/x.ts\n@@ -1 +1 @@\n-old\n+new'
// A dry run that updates `branch` on REPO from the local branch of the same name.
const dryRunOf = (branch: string) =>
  `To https://github.com/o/r.git\n \trefs/heads/${branch}:refs/heads/${branch}\ta1..b2\nDone`

// The git calls a push check makes, as exit code and output, or undefined for any other call: where a tip leaves a
// base (the base itself), the dry run of a push, the diff of a tip's own work (exit 128 for a commit the clone lacks)
// and its patch ID, which follows the diff text as git's follows the diff, and the push URLs of a folder's remote.
function pushCheckAnswer(
  seen: Seen, folder: string, words: readonly string[], stdin?: string,
): [number, string] | undefined {
  const [verb] = words
  if (verb === 'version') return [0, `${seen.gitVersion ?? 'git version 2.56.0'}\n`]
  const localRead = localHistoryAnswer(seen, words)
  if (localRead !== undefined) return localRead
  if (verb === 'rev-parse' && words.includes('--verify')) {
    const branch = /^refs\/heads\/(.+)\^\{commit\}$/.exec(words.at(-1) ?? '')?.[1] ?? ''
    const tip = seen.cloneTips?.[folder]?.[branch]
    return tip === undefined ? [1, ''] : [0, `${tip}\n`]
  }
  if (verb === 'merge-base' && words[1] !== '--is-ancestor') return [0, `${words.at(-2)}\n`]
  if (verb === 'push') {
    seen.dryRuns = [...(seen.dryRuns ?? []), words.join(' ')]
    const named = words.filter(word => !word.startsWith('-'))[2]
    const given = seen.dryRun === undefined ? dryRunOf(named ?? seen.checkedOut?.[folder] ?? 'feature/x') : seen.dryRun
    // Without a force option git rejects an update that would replace the remote's commits.
    const isForced = words.some(word => /^(?:-f|--force|--force-with-lease)$/.test(word))
    const rejected = '!$1[rejected] (non-fast-forward)'
    const out = given === null || isForced ? given : given.replace(/^\+(\t[^\t]+\t).*$/gm, rejected)
    return out === null ? [128, ''] : [/^!/m.test(out) ? 1 : 0, `${out}\n`]
  }
  if (verb === 'diff-tree' && !words.includes('--raw')) return patchTextAnswer(seen, words)
  if (verb === 'patch-id') return patchIdAnswer(seen, words.slice(1), stdin ?? '')
  return remotesAnswer(seen, folder, words) ?? pushedFilesAnswer(seen, words)
}

// The tree of a commit in the clone, and the clone's commits above the gated branches, or undefined for another call.
// The list fails, as in a clone that lacks a branch's tip, unless the call asks for the parents, names the branch
// being pushed and leaves out every gated branch.
function localHistoryAnswer(seen: Seen, words: readonly string[]): [number, string] | undefined {
  const treeOf = /^([0-9a-f]{40})\^\{tree\}$/.exec(words.at(-1) ?? '')?.[1]
  if (words[0] === 'rev-parse' && treeOf !== undefined) return [0, `${seen.trees?.[treeOf] ?? TREE}\n`]
  if (words[0] !== 'rev-list') return undefined
  const needed = ['--parents', 'refs/heads/feature/x', `^${MAIN_SHA}`, `^${DEVELOP_SHA}`]
  if (seen.localCommits === undefined || !needed.every(word => words.includes(word))) return [128, '']
  return [0, seen.localCommits.map(row => `${row.join(' ')}\n`).join('')]
}

// The patch between two commits: of the one file the call names, or of the PR's whole own work.
function patchTextAnswer(seen: Seen, words: readonly string[]): [number, string] {
  const patch = seen.localPatches?.[words[words.indexOf('--') + 1] ?? '']
  if (patch !== undefined) return [0, `diff --git a/x b/x\n${patch}\n`]
  const [fork = '', tip = ''] = words.slice(words.indexOf('--') - 2, words.indexOf('--'))
  seen.diffRanges = [...(seen.diffRanges ?? []), `${fork}..${tip}`]
  const bare = words.includes('--unified=0') ? seen.bareWork?.[tip] : undefined
  const work = bare ?? (seen.ownWork?.[tip] === undefined ? OWN_WORK : seen.ownWork[tip])
  return work === null ? [128, ''] : [0, `${work}\n`]
}

// Where a folder's pushes go: its remotes, the one its config names for the checked-out branch, and their push URLs.
function remotesAnswer(seen: Seen, folder: string, words: readonly string[]): [number, string] | undefined {
  const [verb] = words
  if (verb === 'remote' && words.length === 1) {
    return [0, Object.keys(seen.pushUrls?.[folder] ?? {}).map(name => `${name}\n`).join('')]
  }
  if (verb === 'for-each-ref' && words.some(word => word.includes('%(push:remotename)'))) {
    const pushRemote = seen.pushRemote?.[folder]
    return [0, pushRemote === null ? ' origin\n' : ` origin\n*${pushRemote ?? ''}\n`]
  }
  if (verb === 'remote' && words[1] === 'get-url') return pushUrlsAnswer(seen, folder, words)
  return undefined
}

// The files a raw diff of git lists, for the three the mod asks for: what the PR changes before the push, past where
// its head left the base; what the push changes past that head; and what the PR changes after it.
function rawDiffFiles(seen: Seen, words: readonly string[]) {
  if (words.includes('--merge-base')) return seen.shownFiles
  const isPastHead = words.includes(seen.head ?? 'a1')
  return (isPastHead ? seen.pushChanges : undefined) ?? seen.pushedFiles
}

// The files the pushed commit changes, as git's raw diff lists them, and each one's blob.
function pushedFilesAnswer(seen: Seen, words: readonly string[]): [number, string] | undefined {
  const [verb] = words
  const known = [...(seen.pushedFiles ?? []), ...(seen.pushChanges ?? []), ...(seen.shownFiles ?? [])]
  if (verb === 'diff-tree' && words.includes('--raw')) {
    const lines = (rawDiffFiles(seen, words) ?? []).map(file => {
      const { path, status, mode = '100644' } = file
      const oldMode = status === 'T' ? '100644' : mode
      return `:${oldMode} ${mode} ${'0'.repeat(40)} ${blobIdOf(known.indexOf(file))} ${status}\t${path}\n`
    })
    return [0, lines.join('')]
  }
  if (verb === 'cat-file' && words[2]?.endsWith(':.bindwright/pristine.json')) {
    return seen.pushedRecord === undefined ? [128, ''] : [0, JSON.stringify(seen.pushedRecord)]
  }
  if (verb === 'cat-file' && words[1] === 'blob') {
    const file = known.find((_, at) => blobIdOf(at) === words[2])
    return file === undefined ? [128, ''] : [0, file.text]
  }
  return undefined
}

// The blob id of a pushed file, by its place in the list.
const blobIdOf = (at: number) => (at + 1).toString(16).padStart(40, 'b')

// Exit 2 and nothing printed for a remote the clone does not have, and only the first URL without --all, as git.
function pushUrlsAnswer(seen: Seen, folder: string, words: readonly string[]): [number, string] {
  const urls = seen.pushUrls?.[folder]?.[words.at(-1) ?? '']
  const shown = words.includes('--all') ? urls : urls?.slice(0, 1)
  return shown === undefined ? [2, ''] : [0, `${shown.join('\n')}\n`]
}

// git patch-id takes one mode at most and drops all whitespace before hashing, unless the mode is --verbatim. A
// `commit <id>` line starts a patch, and git prints one `<patch ID> <commit id>` line for each.
function patchIdAnswer(seen: Seen, modes: readonly string[], input: string): [number, string] {
  const known = ['--stable', '--unstable', '--verbatim']
  if (modes.length > 1 || modes.some(mode => !known.includes(mode))) return [129, '']
  if (seen.patchIdOut !== undefined) return [0, seen.patchIdOut]
  const [before = '', ...marked] = input.split(/^commit ([0-9a-f]{40})\n/m)
  const patches: [string, string][] = before === '' ? [] : [['0'.repeat(40), before]]
  for (let at = 0; at < marked.length; at += 2) patches.push([marked[at]!, marked[at + 1] ?? ''])
  const lines = patches.map(([commit, diff]) => `${patchIdOf(hashedPart(diff, modes[0]))} ${commit}\n`)
  return [0, lines.join('')]
}

// What git hashes of one patch: the blob ids of a binary file's `index` line, but not a text file's.
function hashedPart(diff: string, mode: string | undefined): string {
  const kept = /^Binary files /m.test(diff) ? diff : diff.replace(/^index .*\n/gm, '')
  // git reads a header before a file's hunks: a content line straight after `diff --git` ends the patch there.
  const [header = '', next] = kept.split('\n', 2)
  const read = next !== undefined && /^[ +-](?!--)/.test(next) ? header : kept
  return mode === '--verbatim' ? read : read.replace(/\s/g, '')
}

function gitAnswer(
  seen: Seen, [folder = '', ...args]: readonly string[], env?: Record<string, string>, stdin?: string,
) {
  const answer = (exitCode: number, stdout = '') =>
    ({ exitCode, stdout, stderr: '', isStdoutTruncated: seen.isGitCut === true, isStderrTruncated: false })
  seen.gitCalls.push(args.join(' '))
  if (seen.isGitDown) return answer(128)
  const error = seen.gitErrors?.[folder]
  if (error !== undefined) return { ...answer(128), stderr: `${error}\n` }
  const words = subcommandOf(args)
  const [verb] = words
  const pushRead = pushCheckAnswer(seen, folder, words, stdin)
  if (pushRead !== undefined) return answer(...pushRead)
  if (verb === 'rev-parse' && words.includes('--git-path')) return answer(0, `${INFO_FOLDER}\n`)
  if (verb === 'rev-parse') return answer(0, `${seen.shallow?.includes(folder) === true}\n`)
  if (verb === 'merge-tree') {
    seen.mergeEnv = env
    if (seen.isCloneLacking) return answer(128)
    return answer(seen.isMergeConflict ? 1 : 0, `${TREE}\n`)
  }
  const held = seen.history?.[folder]
  if (verb === 'merge-base') return answer(held === undefined || held.includes(words[2] ?? '') ? 0 : 1)
  if (verb === 'for-each-ref') return answer(0, `${seen.redRefs?.[folder] ?? 'refs/heads/feature/x'}\n`)
  if (verb === 'config' && words.includes('--get-regexp')) {
    // Like git, prints only the configured lines whose key the pattern matches, and exits 1 when none does.
    const pattern = new RegExp(words[words.indexOf('--get-regexp') + 1] ?? '')
    const lines = (seen.mergeDriverConfig ?? '').split('\n').filter(line => pattern.test(line.split(' ')[0] ?? ''))
    return lines.length === 0 ? answer(1) : answer(0, `${lines.join('\n')}\n`)
  }
  if (verb === 'config') return answer(0, seen.gitConfig?.[folder] ?? 'core.bare\nfalse\0')
  return answer(0, `${seen.checkedOut?.[folder] ?? 'feature/x'}\n`)
}

// The test runner has timers; the mod sandbox's types do not list them.
declare function setTimeout(callback: () => void, ms: number): unknown

/** A short real wait: room for other work to go ahead (a bound, never what a test waits on to pass). */
export function moment(ms = 100): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
