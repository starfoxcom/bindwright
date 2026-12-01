import type { EngineInterface } from 'claude-code'

import { plainPush } from './plain'

// Whether a piece of work is the red PR's, so a step back holds only that work. Work is the PR's when
// its folder is on the PR's branch or its history holds any of the PR's commits, whatever the branch is
// called; git answers each question, and any answer that is not a clean no keeps the hold.

/** Where a piece of work acts: a folder (undefined for the shell's own), and whether it pushes from there. */
export type WorkStep = { folder?: string; isPush?: boolean }

/** The red PR's head branch and its commits as GitHub lists them now; a branch built on its work holds one. */
export type RedPr = { branch: string; commits: readonly string[] }

type GitAnswer = { exitCode: number; out: string }
const NO_ANSWER: GitAnswer = { exitCode: -1, out: '' }

// What git answers in `folder`, or in the shell's folder when undefined: the one its last `cd` left it in,
// which the session's folder follows, read again on every call. Replace refs are ignored, so history reads
// as stored. Output cut at the engine's limit, a timeout or a failure to start is no answer.
async function gitIn($: EngineInterface, folder: string | undefined, args: readonly string[]): Promise<GitAnswer> {
  try {
    const cwd = await $.session.cwd()
    const argv = ['git', '--no-replace-objects', '-C', folder ?? cwd, ...args]
    const run = await $.process.run(argv, { cwd, timeoutMs: 10_000 })
    return run.isStdoutTruncated ? NO_ANSWER : { exitCode: run.exitCode, out: run.stdout.trim() }
  } catch {
    return NO_ANSWER
  }
}

// Whether the folder's history holds any of `commits`. `git merge-base --is-ancestor` exits 0 for yes and
// 1 for no; anything else (a commit the repo lacks, a failure) is no answer, which counts as yes.
async function holdsAny($: EngineInterface, folder: string | undefined, commits: readonly string[]) {
  for (const commit of commits) {
    if ((await gitIn($, folder, ['merge-base', '--is-ancestor', commit, 'HEAD'])).exitCode !== 1) return true
  }
  return false
}

// Config keys under which a plain push may send refs it does not name, delete or force them, or push
// another repository: a mirror or push refspec on a remote, and submodule recursion. Any value counts.
const PUSHES_ELSEWHERE = /^(?:remote\..+\.(?:mirror|push)|push\.recursesubmodules|submodule\.recurse)$/
// The `push.default` values under which a push of plain names sends each to its own name, or nothing.
const SAME_NAME_PUSHES = new Set(['simple', 'current', 'nothing'])

/**
 * Whether a folder's config, as `git config --null --list` prints it (each entry `key`, or `key` and a
 * newline and its value, ending in a NUL), may send a push past the names it carries. An unread config
 * counts as one.
 */
function pushesMore(config: GitAnswer): boolean {
  if (config.exitCode !== 0 || !config.out) return true
  return config.out.split('\0').some(entry => {
    const end = entry.indexOf('\n')
    const key = (end < 0 ? entry : entry.slice(0, end)).toLowerCase()
    if (PUSHES_ELSEWHERE.test(key)) return true
    return key === 'push.default' && !SAME_NAME_PUSHES.has(end < 0 ? '' : entry.slice(end + 1).trim().toLowerCase())
  })
}

/** The folder holding the file an edit names, or undefined without a path. A root keeps its separator. */
export function folderOf(e: unknown): string | undefined {
  const input = e as { file_path?: unknown; notebook_path?: unknown }
  const path = typeof input.file_path === 'string' ? input.file_path : input.notebook_path
  if (typeof path !== 'string' || !/[\\/]/.test(path)) return undefined
  const folder = path.replace(/[\\/][^\\/]*$/, '')
  // `/a.ts` is in `/` and `C:\a.ts` in `C:\`; a bare `C:` is that drive's current folder instead.
  return folder === '' || /^[a-zA-Z]:$/.test(folder) ? folder + path[folder.length] : folder
}

/**
 * A plain Bash commit or push, which acts in the shell's folder, as one step; null for anything else. The
 * PowerShell tool keeps a folder of its own, which the session's folder may not follow.
 */
export function commandSteps(command: string, isPowerShell: boolean): WorkStep[] | null {
  const isPush = isPowerShell ? null : plainPush(command)
  return isPush === null ? null : [{ isPush }]
}

// Whether a push from `folder` may carry the red PR's work: a local branch holds any of its commits (each
// `--contains` adds one, and a branch holding any is listed), or the config may send refs the push does
// not name. A push of names that hold none of its commits can update the PR's branch only by force, which
// no plain push asks for.
async function mayPushRedWork($: EngineInterface, folder: string | undefined, red: RedPr): Promise<boolean> {
  const contains = red.commits.flatMap(commit => ['--contains', commit])
  const refs = await gitIn($, folder, ['for-each-ref', ...contains, '--format=%(refname)', 'refs/heads/'])
  if (refs.exitCode !== 0 || refs.out) return true
  return pushesMore(await gitIn($, folder, ['config', '--null', '--list']))
}

/**
 * Whether the work may be the red PR's: in the folder of any of `steps`, its branch is checked out or the
 * history holds any of its commits, a push there may carry its work, or the command names its branch.
 * Branch names compare without case, as refs do on Windows and macOS. An unknown PR, unread steps or any
 * answer from git that is not a clean no count as yes, so a hold never lifts on a guess.
 */
export async function mayBeOn(
  $: EngineInterface,
  red: RedPr | undefined,
  steps: readonly WorkStep[] | null,
  command = '',
): Promise<boolean> {
  const wanted = red?.branch.toLowerCase()
  if (!red || !wanted || !steps || command.toLowerCase().includes(wanted)) return true
  for (const { folder, isPush } of steps) {
    const name = await gitIn($, folder, ['branch', '--show-current'])
    if (name.exitCode !== 0 || name.out.toLowerCase() === wanted) return true
    // A shallow clone gives its oldest commits no parents, so a commit test there may answer a false no.
    const shallow = await gitIn($, folder, ['rev-parse', '--is-shallow-repository'])
    if (shallow.exitCode !== 0 || shallow.out !== 'false') return true
    if (await holdsAny($, folder, red.commits)) return true
    if (isPush && (await mayPushRedWork($, folder, red))) return true
  }
  return false
}

// The GitHub repo `origin` points at, as `owner/repo`, read from an https, ssh:// or scp-style URL on
// github.com. Any other host or form is none.
const GITHUB_PREFIX = String.raw`(?:https://github\.com/|ssh://git@github\.com/|git@github\.com:)`
const GITHUB_REMOTE = new RegExp(String.raw`^${GITHUB_PREFIX}([\w.-]+)/([\w.-]+?)(?:\.git)?/?$`)

async function originRepo($: EngineInterface): Promise<string | undefined> {
  const origin = await gitIn($, undefined, ['remote', 'get-url', 'origin'])
  const match = origin.exitCode === 0 ? GITHUB_REMOTE.exec(origin.out) : null
  return match ? `${match[1]}/${match[2]}` : undefined
}

// The protected branches of the repo on GitHub, by name. Any failure, or none, reads as an empty list.
async function protectedBranches($: EngineInterface, repo: string): Promise<string[]> {
  try {
    const argv = ['gh', 'api', `repos/${repo}/branches?protected=true`, '--paginate', '--jq', '.[].name']
    const run = await $.process.run(argv, { cwd: await $.session.cwd(), timeoutMs: 30_000 })
    if (run.exitCode !== 0 || run.isStdoutTruncated) return []
    return run.stdout.trim().split('\n').filter(name => name !== '')
  } catch {
    return []
  }
}

// Whether a branch's active rules require a pull request, so its commits went through one. A protection that
// only blocks force pushes lets a commit in unreviewed. Only rulesets say so: classic protection needs an admin
// token to read, so a repo that uses only classic protection gets no exemption. Any failure is no.
async function requiresPullRequest($: EngineInterface, repo: string, branch: string): Promise<boolean> {
  try {
    const path = `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`
    const jq = '[.[] | select(.type == "pull_request")] | length'
    const run = await $.process.run(['gh', 'api', path, '--jq', jq], { cwd: await $.session.cwd(), timeoutMs: 30_000 })
    if (run.exitCode !== 0 || run.isStdoutTruncated) return false
    const count = run.stdout.trim()
    return /^\d+$/.test(count) && Number(count) >= 1
  } catch {
    return false
  }
}

// The branches of origin's repo that count as a gate: protected, and with a rule requiring a pull request.
// Their names are the only refs a branch's commits may be compared with. Empty when none is known.
async function gatedBranches($: EngineInterface): Promise<string[]> {
  const repo = await originRepo($)
  if (repo === undefined) return []
  const gated: string[] = []
  for (const name of await protectedBranches($, repo)) {
    if (await requiresPullRequest($, repo, name)) gated.push(name)
  }
  return gated
}

// The origin refs of the gated branches a branch's commits are compared with. Another remote's branch of the
// same name may be a fork's, which no gate covers. origin's HEAD and the branch's own copy on origin are left
// out, since the branch's own commits would sit on that copy.
function comparedRefs(listing: string, branch: string, gatedNames: readonly string[]): string[] {
  const wanted = branch.toLowerCase()
  return listing.split('\n').filter(ref => {
    const name = /^refs\/remotes\/origin\/(.+)$/.exec(ref)?.[1] ?? ''
    return gatedNames.includes(name) && !ref.endsWith('/HEAD') && name.toLowerCase() !== wanted
  })
}

// Whether a `rev-list --parents` line (a merge, then its parents) is a merge git makes by itself: its tree is
// the one `merge-tree --write-tree` gives for its two parents. A conflict makes git exit 1, which is no.
async function isGitMerge($: EngineInterface, line: string): Promise<boolean> {
  const [merge, ...parents] = line.split(' ')
  if (!merge || parents.length !== 2) return false
  const tree = await gitIn($, undefined, ['rev-parse', `${merge}^{tree}`])
  const written = await gitIn($, undefined, ['merge-tree', '--write-tree', ...parents])
  const writtenTree = written.out.split('\n')[0]
  return tree.exitCode === 0 && written.exitCode === 0 && !!writtenTree && tree.out === writtenTree
}

/**
 * Whether the session's branch brings nothing new: every commit it holds is already on a branch of origin whose
 * rules require a pull request (it went through one), and each merge it holds is one git makes by itself, with
 * a tree git would give. The gate's names and origin's refs both come from origin's own repo on GitHub. Such a
 * PR (a cascade or a back-merge) carries no design to research. Any answer from git or GitHub that is not a
 * clean one counts as no.
 */
export async function bringsNothingNew($: EngineInterface): Promise<boolean> {
  const branch = await gitIn($, undefined, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (branch.exitCode !== 0 || !branch.out) return false
  const shallow = await gitIn($, undefined, ['rev-parse', '--is-shallow-repository'])
  if (shallow.exitCode !== 0 || shallow.out !== 'false') return false
  const gatedNames = await gatedBranches($)
  if (gatedNames.length === 0) return false
  const listing = await gitIn($, undefined, ['for-each-ref', '--format=%(refname)', 'refs/remotes/'])
  const refs = listing.exitCode === 0 ? comparedRefs(listing.out, branch.out, gatedNames) : []
  if (refs.length === 0) return false
  const exclusions = ['--not', ...refs]
  const own = await gitIn($, undefined, ['rev-list', '--no-merges', 'HEAD', ...exclusions])
  if (own.exitCode !== 0 || own.out !== '') return false
  const merges = await gitIn($, undefined, ['rev-list', '--merges', '--parents', 'HEAD', ...exclusions])
  if (merges.exitCode !== 0) return false
  for (const line of merges.out === '' ? [] : merges.out.split('\n')) {
    if (!(await isGitMerge($, line))) return false
  }
  return true
}
