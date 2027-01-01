import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import { gitIn, isSessionFolder, readCommits } from './branch'
import { systemPath } from './command'
import { ghApi, pushBringsNothingNew, tipOf } from './nothing-new'
import { plainPushNames } from './plain'
import { prRefsOf, type PrRefs } from './pr-view'
import { pushLandsUpdate } from './update-pr'

type PlainPush = NonNullable<ReturnType<typeof plainPushNames>>

// Which open PRs of this session a push changes. git itself says which refs the push would update and where,
// through a dry run of the same push; for a push from another folder, that clone's config says only where it sends,
// so one that may reach a PR's repo changes it, unless pushLandsUpdate (update-pr.ts) passes the one branch it
// names. A PR is changed when one of those updates lands on its branch in its repo and carries other own work than
// its head on GitHub: its diff from where it leaves its base branch, at the tip GitHub shows now, read as git's patch
// ID of each file. Line numbers do not count, so a push that only merges the base in leaves it as it was, while
// whitespace and the context lines keep what each change holds and where it sits; only in a file the base changed
// too may the context lines differ. A push that leaves the PR nothing but commits of gated branches and git's own
// merges of them (nothing-new.ts), or that pushLandsUpdate passes, brings no work of its own either. Any answer that is
// not a clean yes counts as a change.

/**
 * One ref a push would update: the remote's address, the local source and remote destination, and git's flag. A push
 * from another folder names its `clone`; its destination is empty, since that clone's config may send the branch
 * under another name, and so is its source unless it is the commit of the one branch the push names.
 */
type Update = { remote: string; from: string; to: string; flag: string; clone?: string }

// `--porcelain` prints `To <address>`, then a `<flag>\t<from>:<to>\t<summary>` line per ref, then `Done`. The flag is
// `=` for a ref already up to date and `!` for one the remote would reject; neither changes the remote.
const UPDATE_LINE = /^(.)\t([^\t:]*):([^\t]+)\t/

/**
 * The refs a plain push of `names` from the shell's folder, with its `force` options and `--delete` when it deletes,
 * would update, from `git push --dry-run --porcelain`, or undefined when git gives no full answer. With
 * `commitsFirst`, a commit lands before the push, so a ref up to date now counts too. The dry run sends nothing, so
 * it skips the push hooks, which the real push runs, and git never stops to ask for credentials.
 */
async function updatesOf(
  $: EngineInterface, { names, force, isDelete, commitsFirst }: PlainPush,
): Promise<Update[] | undefined> {
  const env = { GIT_TERMINAL_PROMPT: '0' }
  const options = [...force, ...(isDelete ? ['--delete'] : [])]
  const args = ['push', '--dry-run', '--porcelain', '--no-verify', ...options, ...names]
  const run = await gitIn($, undefined, args, { env })
  const lines = run.out.split(/\r?\n/)
  if ((run.exitCode !== 0 && run.exitCode !== 1) || lines.at(-1) !== 'Done') return undefined
  const updates: Update[] = []
  let remote = ''
  for (const line of lines) {
    if (line.startsWith('To ')) remote = line.slice(3)
    const [, flag = '', from = '', to = ''] = UPDATE_LINE.exec(line) ?? []
    if (flag && (flag !== '!' && (commitsFirst || flag !== '='))) updates.push({ remote, from, to, flag })
  }
  return updates
}

// The remotes a push from the clone in `folder` may send to: the one it names, or else every remote the clone has and
// the one its config names for the checked-out branch, which may be an address no remote has. Undefined when git
// cannot say, as with no branch checked out: `remote.pushDefault` still counts there, and no line shows it.
async function remotesOf($: EngineInterface, folder: string, named?: string): Promise<string[] | undefined> {
  if (named !== undefined) return [named]
  const all = await gitIn($, folder, ['remote'])
  const branches = await gitIn($, folder, ['for-each-ref', '--format=%(HEAD)%(push:remotename)', 'refs/heads'])
  if (all.exitCode !== 0 || branches.exitCode !== 0) return undefined
  const checkedOut = branches.out.split(/\r?\n/).find(line => line.startsWith('*'))
  if (checkedOut === undefined) return undefined
  return [...new Set([...all.out.split(/\r?\n/), checkedOut.slice(1)])].filter(name => name !== '')
}

/**
 * Every address a push from another `folder` may send to: the push URLs of its remotes, read from that clone's
 * config, which contacts no remote and runs nothing the clone configures before the command is approved. Undefined
 * when git cannot say for any of them.
 */
async function pushAddressesOf($: EngineInterface, names: string[], clone: string): Promise<string[] | undefined> {
  const addresses: string[] = []
  for (const remote of (await remotesOf($, clone, names[0])) ?? []) {
    const run = await gitIn($, clone, ['remote', 'get-url', '--push', '--all', remote])
    const urls = run.out.split(/\r?\n/).filter(line => line !== '')
    if (run.exitCode !== 0 || urls.length === 0) return undefined
    addresses.push(...urls)
  }
  return addresses.length > 0 ? addresses : undefined
}

// The commit a push from `clone` sends when it names one branch of it and deletes nothing, else ''.
async function branchTip($: EngineInterface, { names, isDelete }: PlainPush, clone: string): Promise<string> {
  const [, branch = '', ...others] = names
  if (isDelete || others.length > 0 || !/^\w[\w./-]*$/.test(branch)) return ''
  const args = ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${branch}^{commit}`]
  const run = await readCommits($, clone, args)
  return run.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(run.out) ? run.out : ''
}

// The updates of a push from another folder, one for each address it sends to.
async function elsewhere($: EngineInterface, push: PlainPush): Promise<Update[] | undefined> {
  const { names, folder = '' } = push
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  // On Windows only a Git Bash drive path (/c/...) has a Windows form here: a mount such as /tmp has none, and a bare
  // `C:` would be that drive's current folder, not its root.
  if (isWindows && /^\/(?![A-Za-z]\/)/.test(folder)) return undefined
  const clone = systemPath(folder, isWindows)
  const addresses = await pushAddressesOf($, names, clone)
  if (addresses === undefined) return undefined
  const from = await branchTip($, push, clone)
  return addresses.map(remote => ({ remote, from, to: '', flag: '', clone }))
}

// Whether a remote's address may be the PR's head repo (`owner/name`): its last two path parts name it, `.git`
// aside, or GitHub, which follows a rename or transfer, reports them as that repo now. An address that does not end
// in two such parts, or that GitHub does not answer for, may be any repo.
async function mayBeHeadRepo($: EngineInterface, remote: string, headRepo: string): Promise<boolean> {
  const [, owner, name] = /([^/:\\]+)[/:\\]([^/:\\]+?)(?:\.git)?[/\\]?$/.exec(remote) ?? []
  const named = `${owner}/${name}`.toLowerCase()
  if (owner === undefined || named === headRepo.toLowerCase()) return true
  const current = await ghApi($, `repos/${owner}/${name}`, '.full_name')
  return current === undefined || current.toLowerCase() === headRepo.toLowerCase()
}

// git's patch ID hashes binary and mode changes from 2.39 on; an older git counts as one that cannot compare.
async function isGitRecent($: EngineInterface): Promise<boolean> {
  const version = (await gitIn($, undefined, ['version'])).out
  const [, major = '0', minor = '0'] = /git version (\d+)\.(\d+)/.exec(version) ?? []
  return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 39)
}

// The PR's own diff from git's plumbing, which reads none of the user's diff settings. Full blob ids let the patch ID
// tell two versions of a binary file apart, and show the blob each file's change starts from.
const DIFF = [
  'diff-tree', '-p', '-r', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none',
]
// git's default context lines, so work moved within a file changes its patch ID.
const CONTEXT = 3
const PATCH_ID = /^[0-9a-f]{40,64}$/
// After a line feed only: with the `m` flag `^` also matches after a CR, U+2028 and U+2029, inside a diff line.
const FILE_START = /(?<=\n)(?=diff --git )/

/** One file's part of a diff: the blob its change starts from (empty when the diff names none), and its patch ID. */
type FileWork = { from: string; id: string }

// The patch ID of each diff from one git run, in order, or undefined when git does not give exactly one for each.
// patch-id reads `git log -p` output, so a `commit <id>` line before each diff starts a patch, and git prints one
// `<patch ID> <commit id>` line per patch.
async function patchIdsOf($: EngineInterface, diffs: readonly string[]): Promise<string[] | undefined> {
  if (diffs.length === 0) return []
  // Every diff ends its last line, so no marker is glued onto a line of the diff before it.
  if (diffs.some(diff => !diff.endsWith('\n'))) return undefined
  const marker = (at: number) => (at + 1).toString(16).padStart(40, '0')
  const stdin = diffs.map((diff, at) => `commit ${marker(at)}\n${diff}`).join('')
  // Without --verbatim git drops all whitespace before hashing, so a reindent would read as the same work.
  const run = await gitIn($, undefined, ['patch-id', '--verbatim'], { stdin })
  const lines = run.out.split(/\r?\n/).filter(line => line !== '')
  if (run.exitCode !== 0 || lines.length !== diffs.length) return undefined
  const ids = lines.map((line, at) => {
    const [id = '', commit] = line.split(' ')
    return PATCH_ID.test(id) && commit === marker(at) ? id : undefined
  })
  return ids.every(id => id !== undefined) ? ids : undefined
}

// The diff from where `tip` leaves `base` to `tip`, at `context` lines, by file, each keyed by its `diff --git` line;
// or undefined when git cannot read it, as for a commit this clone lacks. An empty diff has no files.
async function fileWork(
  $: EngineInterface, base: string, tip: string, context: number,
): Promise<Map<string, FileWork> | undefined> {
  const fork = await gitIn($, undefined, ['merge-base', '--end-of-options', base, tip])
  if (fork.exitCode !== 0 || !fork.out) return undefined
  const args = [...DIFF, `--unified=${context}`, fork.out.split('\n')[0]!, tip, '--']
  // Untrimmed, so spaces at the end of the diff's last line count.
  const diff = await gitIn($, undefined, args, { isTrimmed: false })
  // Output read as text turns bytes that are not UTF-8 into U+FFFD, so two edits could read alike.
  if (diff.exitCode !== 0 || diff.out.includes('\uFFFD')) return undefined
  // A change of type, as from a file to a symlink, prints a deletion and an addition under the same line: one file.
  const files = new Map<string, string>()
  for (const part of diff.out.split(FILE_START).filter(text => text !== '')) {
    const header = part.split('\n', 1)[0]!
    files.set(header, (files.get(header) ?? '') + part)
  }
  const ids = await patchIdsOf($, [...files.values()])
  if (ids === undefined || [...files.keys()].some(header => !header.startsWith('diff --git '))) return undefined
  const fromOf = (file: string) => /\nindex ([0-9a-f]+)\.\./.exec(file)?.[1] ?? ''
  return new Map([...files].map(([header, file], at) => [header, { from: fromOf(file), id: ids[at]! }]))
}

// Whether `tip` carries the head's own work, `theirs`: each file's patch ID matches, or the base changed that file
// under the PR's lines (its change starts from another blob) and its changed lines alone match, so only the context
// lines the base wrote differ, as after a merge that resolved a changelog conflict by keeping both sides.
async function isSameWork(
  $: EngineInterface, baseTip: string, head: string, theirs: Map<string, FileWork>, tip: string,
): Promise<boolean> {
  const ours = await fileWork($, baseTip, tip, CONTEXT)
  if (ours === undefined || ours.size !== theirs.size) return false
  const moved: string[] = []
  for (const [file, work] of theirs) {
    const own = ours.get(file)
    if (own === undefined || (own.id !== work.id && own.from === work.from)) return false
    if (own.id !== work.id) moved.push(file)
  }
  if (moved.length === 0) return true
  const theirsBare = await fileWork($, baseTip, head, 0)
  const oursBare = await fileWork($, baseTip, tip, 0)
  return moved.every(file => {
    const id = theirsBare?.get(file)?.id
    return id !== undefined && id === oursBare?.get(file)?.id
  })
}

// Whether the updates leave the PR's own work as GitHub shows it: none lands on its branch in its head repo, or each
// one that does carries the same patch ID as its head, brings nothing new or is one pushLandsUpdate passes. Deleting
// the branch changes it, and so does a push after a commit in the same command, whose work the branch does not hold
// yet. A push from another folder to its head repo is read in that clone, by pushLandsUpdate alone. The base
// branch lives in `baseRepo`.
async function leavesWork(
  $: EngineInterface, baseRepo: string, pr: PrRefs, updates: readonly Update[], push: PlainPush,
) {
  if (!pr.headRepo) return false
  const onPr: Update[] = []
  for (const u of updates) {
    const mayLand = u.to === '' || u.to === `refs/heads/${pr.branch}`
    if (mayLand && (await mayBeHeadRepo($, u.remote, pr.headRepo))) onPr.push(u)
  }
  if (onPr.length === 0) return true
  if (push.commitsFirst || !pr.base || !pr.head || onPr.some(u => u.flag === '-' || !u.from)) return false
  const baseTip = await tipOf($, baseRepo, pr.base)
  if (baseTip === undefined) return false
  const refs = { base: pr.base, baseTip, head: pr.branch }
  for (const { from, clone } of onPr) {
    if (clone === undefined) {
      const theirs = await fileWork($, baseTip, pr.head, CONTEXT)
      if (theirs === undefined) return false
      if (await isSameWork($, baseTip, pr.head, theirs, from)) continue
      if (await pushBringsNothingNew($, baseRepo, pr.branch, from)) continue
    }
    if (!(await pushLandsUpdate($, baseRepo, refs, { prHead: pr.head, tip: from, clone }))) return false
  }
  return true
}

// The plain push a Bash command makes, or null. A first `cd` or a `git -C` into the shell's own folder moves nowhere,
// so that push is read as one from the shell's folder.
async function plainPushOf($: EngineInterface, command: string, isPowerShell: boolean): Promise<PlainPush | null> {
  const push = isPowerShell ? null : plainPushNames(command)
  if (push?.folder === undefined || !(await isSessionFolder($, push.folder))) return push
  return { names: push.names, force: push.force, isDelete: push.isDelete, commitsFirst: push.commitsFirst }
}

/**
 * The open PRs of `watches`, as `owner/repo#number`, whose own work a main-session push may change. Only a plain
 * Bash push is dry-run, and only while a watched PR is open; any other push changes every open PR, as does one
 * GitHub or git cannot read.
 */
export async function prsChangedBy(
  $: EngineInterface, watches: readonly Watch[], command: string, isPowerShell: boolean,
): Promise<string[]> {
  const open = new Map<string, { repo: string; pr: PrRefs | undefined }>()
  for (const w of watches) {
    const key = `${w.repo}#${w.number}`
    if (open.has(key)) continue
    const pr = await prRefsOf($, w)
    if (pr?.state !== 'MERGED' && pr?.state !== 'CLOSED') open.set(key, { repo: w.repo, pr })
  }
  if (open.size === 0) return []
  const push = await plainPushOf($, command, isPowerShell)
  const canRun = push !== null && (await isGitRecent($))
  const updates = !canRun ? undefined : push.folder === undefined ? await updatesOf($, push) : await elsewhere($, push)
  const changed: string[] = []
  for (const [key, { repo, pr }] of open) {
    const isRead = pr !== undefined && push !== null && updates !== undefined
    if (!isRead || !(await leavesWork($, repo, pr, updates, push))) changed.push(key)
  }
  return changed
}
