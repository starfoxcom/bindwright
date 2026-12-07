import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import { gitIn, isSessionFolder } from './branch'
import { systemPath } from './command'
import { ghApi, tipOf } from './nothing-new'
import { plainPushNames } from './plain'
import { prRefsOf, type PrRefs } from './pr-view'

type PlainPush = NonNullable<ReturnType<typeof plainPushNames>>

// Which open PRs of this session a push changes. git itself says which refs the push would update and where, through
// a dry run of the same push; for a push from another folder, that clone's config says only where it sends, so one
// that may reach a PR's repo changes it. A PR is changed when one of those updates lands on its branch in its repo and
// carries other own work than its head on GitHub: its diff from where it leaves its base branch, at the tip GitHub
// shows now, read as git's patch ID of each file. Line numbers do not count, so a push that only merges the base in
// leaves it as it was, while whitespace and the context lines keep what each change holds and where it sits; only in
// a file the base changed too may the context lines differ, and a line the head added be missing where the merge kept
// the base's copy of it in the same place. Any answer that is not a clean "the same" counts as a change.

/**
 * One ref a push would update: the remote's address, the local source and remote destination, and git's flag. A push
 * from another folder updates refs this clone cannot name, so its source and destination are empty.
 */
type Update = { remote: string; from: string; to: string; flag: string }

// `--porcelain` prints `To <address>`, then a `<flag>\t<from>:<to>\t<summary>` line per ref, then `Done`. The flag is
// `=` for a ref already up to date and `!` for one the remote would reject; neither changes the remote.
const UPDATE_LINE = /^(.)\t([^\t:]*):([^\t]+)\t/

/**
 * The refs a plain push of `names` from the shell's folder, with its `force` options, would update, from
 * `git push --dry-run --porcelain`, or undefined when git gives no full answer. With `commitsFirst`, a commit lands
 * before the push, so a ref up to date now counts too. The dry run sends nothing, so it skips the push hooks, which
 * the real push runs, and git never stops to ask for credentials.
 */
async function updatesOf(
  $: EngineInterface, { names, force, commitsFirst }: PlainPush,
): Promise<Update[] | undefined> {
  const env = { GIT_TERMINAL_PROMPT: '0' }
  const args = ['push', '--dry-run', '--porcelain', '--no-verify', ...force, ...names]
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

/**
 * Every address a push from another `folder` would send to: the push URLs of the remote it names first, read from
 * that clone's config, which contacts no remote and runs nothing the clone configures before the command is approved.
 * Undefined when it names no remote or git cannot say.
 */
async function pushAddressesOf($: EngineInterface, { names, folder = '' }: PlainPush): Promise<string[] | undefined> {
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  // On Windows only a Git Bash drive path (/c/...) has a Windows form here: a mount such as /tmp has none, and a bare
  // `C:` would be that drive's current folder, not its root.
  if (names.length === 0 || (isWindows && /^\/(?![A-Za-z]\/)/.test(folder))) return undefined
  const run = await gitIn($, systemPath(folder, isWindows), ['remote', 'get-url', '--push', '--all', names[0]!])
  const addresses = run.out.split(/\r?\n/).filter(line => line !== '')
  return run.exitCode === 0 && addresses.length > 0 ? addresses : undefined
}

// The updates of a push from another folder: a ref this clone cannot name at each address it sends to.
async function elsewhere($: EngineInterface, push: PlainPush): Promise<Update[] | undefined> {
  const addresses = await pushAddressesOf($, push)
  return addresses?.map(remote => ({ remote, from: '', to: '', flag: '' }))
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

/**
 * One hunk line: its text with its mark, `+`, `-` or a space for a context line, followed by git's `\ No newline at
 * end of file` when that marker comes after it; its line number in the old file and in the new one, 0 on a side the
 * line is not on; and the hunk it is in, counted from 1.
 */
type HunkLine = { text: string; old: number; new: number; hunk: number }

/**
 * One file's part of a diff: the blob its change starts from (empty when the diff names none), its patch ID, its
 * header above the first hunk less the `index` line, whose blob ids differ whenever the base moved the file, its
 * hunk lines, and whether git printed it in two parts, as for a change of type.
 */
type FileWork = { from: string; id: string; header: string; lines: HunkLine[]; isTypeChange: boolean }

// A hunk's `@@ -<old start>[,<count>] +<new start>[,<count>] @@` line.
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

// One file's header and hunk lines, split at its first hunk, so the `---` and `+++` lines stay in the header.
function partsOf(file: string): Pick<FileWork, 'header' | 'lines'> {
  const hunks = file.indexOf('\n@@')
  const top = hunks < 0 ? file : file.slice(0, hunks)
  const lines: HunkLine[] = []
  let [old, now, count] = [0, 0, 0]
  for (const text of hunks < 0 ? [] : file.slice(hunks + 1).split('\n')) {
    const [hunk, oldStart, newStart] = HUNK.exec(text) ?? []
    if (hunk !== undefined) [old, now, count] = [Number(oldStart), Number(newStart), count + 1]
    const mark = text[0]
    if (mark === '\\' && lines.length > 0) lines.at(-1)!.text += `\n${text}`
    if (hunk !== undefined || (mark !== ' ' && mark !== '-' && mark !== '+')) continue
    lines.push({ text, old: mark === '+' ? 0 : old++, new: mark === '-' ? 0 : now++, hunk: count })
  }
  return { header: top.split('\n').filter(line => !line.startsWith('index ')).join('\n'), lines }
}

// The index of the first changed line of `lines` at or after `from`, or their length when none is left.
function nextChange(lines: readonly HunkLine[], from: number): number {
  const at = lines.findIndex((line, index) => index >= from && !line.text.startsWith(' '))
  return at < 0 ? lines.length : at
}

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
  const workOf = (file: string, at: number): FileWork => ({
    from: fromOf(file), id: ids[at]!, ...partsOf(file), isTypeChange: file.split(FILE_START).length > 1,
  })
  return new Map([...files].map(([header, file], at) => [header, workOf(file, at)]))
}

// Where the tip's diff `lines` keeps the base's copy of `line`, a line the head added, between `from` and the tip's
// next changed line `to`, or -1: a context line of the same text at a line the base added, joined to the line before
// `from` or to the one at `to` by lines the base added, all in one hunk, so the base's copy and the head's neighbour
// form one block, as git's zealous merge leaves a line both sides added at the edge of a conflict. A side counts
// only when `near` says the head itself had the line right beside that neighbour.
function foldOf(lines: readonly HunkLine[], line: string, from: number, to: number, baseAdded: Set<number>,
  near: { before: boolean; after: boolean }): number {
  if (!line.startsWith('+')) return -1
  const isJoined = (run: readonly HunkLine[], anchor?: HunkLine) =>
    anchor !== undefined && run.every(kept => kept.hunk === anchor.hunk && baseAdded.has(kept.old))
  for (let index = from; index < to; index++) {
    if (lines[index]!.text !== ` ${line.slice(1)}`) continue
    if ((near.before && isJoined(lines.slice(from, index + 1), lines[from - 1]))
      || (near.after && isJoined(lines.slice(index, to), lines[to]))) {
      return index
    }
  }
  return -1
}

// Whether the head's added lines `first` and `second` sit next to each other in the head's own file.
const areNeighbours = (first?: HunkLine, second?: HunkLine) =>
  first !== undefined && second !== undefined && first.new > 0 && second.new === first.new + 1

// Whether the tip's diff of a file holds the head's changed lines, `theirs`, in order and nothing else, where a line
// the head added may be missing only when a merge folded it into the base's copy (foldOf). The tip's diff starts from
// the base commit it merged, where `base`, the base's own diff, ends, so a context line's old number is the base's new
// number for it. A file with no changed text lines (a binary file), another header (a mode change) or two parts (a
// change of type, whose first part may be a binary file's) is left to its patch ID, which already differs.
function keepsOwnLines(theirs?: FileWork, tip?: FileWork, base?: FileWork): boolean {
  const own = (theirs?.lines ?? []).filter(line => !line.text.startsWith(' '))
  if (tip === undefined || own.length === 0 || theirs?.header !== tip.header) return false
  if (theirs.isTypeChange || tip.isTypeChange) return false
  const baseAdded = new Set((base?.lines ?? []).filter(line => line.text.startsWith('+')).map(line => line.new))
  let at = 0
  for (const [index, { text: line }] of own.entries()) {
    const next = nextChange(tip.lines, at)
    const near = {
      before: areNeighbours(own[index - 1], own[index]), after: areNeighbours(own[index], own[index + 1]),
    }
    const fold = tip.lines[next]?.text === line ? next : foldOf(tip.lines, line, at, next, baseAdded, near)
    if (fold < 0) return false
    at = fold + 1
  }
  return nextChange(tip.lines, at) === tip.lines.length
}

// Whether `tip` carries the head's own work, `theirs`: each file's patch ID matches, or the base changed that file
// under the PR's lines (its change starts from another blob) and its diff holds the head's changed lines
// (keepsOwnLines), so only the context lines the base wrote differ, as after a merge that resolved a changelog
// conflict by keeping both sides, or folded a heading both sides added into the base's copy.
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
  // What the base added since the head left it, up to the base commit the tip merged, which may be older than the
  // base's tip: the tip's diff starts from that commit, so the line numbers of the two diffs meet there.
  const merged = (await gitIn($, undefined, ['merge-base', '--end-of-options', baseTip, tip])).out.split('\n')[0]
  const baseBare = merged ? await fileWork($, head, merged, 0) : undefined
  return moved.every(file => keepsOwnLines(theirsBare?.get(file), ours.get(file), baseBare?.get(file)))
}

// Whether the updates leave the PR's own work as GitHub shows it: none lands on its branch in its head repo, or each
// one that does carries the same patch ID as its head. Deleting the branch changes it, and so does a push after a
// commit in the same command, whose work the branch does not hold yet, or a push from another folder to its head repo,
// whose refs the shell's clone does not read. The base branch lives in `baseRepo`.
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
  const theirs = baseTip === undefined ? undefined : await fileWork($, baseTip, pr.head, CONTEXT)
  if (baseTip === undefined || theirs === undefined) return false
  for (const update of onPr) if (!(await isSameWork($, baseTip, pr.head, theirs, update.from))) return false
  return true
}

// The plain push a Bash command makes, or null. A first `cd` or a `git -C` into the shell's own folder moves nowhere,
// so that push is read as one from the shell's folder.
async function plainPushOf($: EngineInterface, command: string, isPowerShell: boolean): Promise<PlainPush | null> {
  const push = isPowerShell ? null : plainPushNames(command)
  if (push?.folder === undefined || !(await isSessionFolder($, push.folder))) return push
  return { names: push.names, force: push.force, commitsFirst: push.commitsFirst }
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
