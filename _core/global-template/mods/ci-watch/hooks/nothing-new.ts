import type { EngineInterface } from 'claude-code'

import { gitIn } from './branch'

// Whether a PR from a named branch of a named GitHub repo brings nothing new to that repo's gated branches (a
// cascade or a back-merge). Before a PR opens, every question about history goes to GitHub: the
// ids of its protected branches, the commits each compare lists, and each merge's trees. Git rebuilds a merge's tree
// from its parents' trees alone, with the first parent's tree as the attribute source and only git's built-in merge
// drivers in force, so a merge that git rebuilds differently is no proof. No local history, graft, replace ref or
// commit graph can change that answer. A push to an open PR sends commits GitHub does not have yet, so there the
// clone answers for the commits and trees, and GitHub for the protected branches. Any answer that is not a clean yes
// counts as no.

const HEX40 = /^[0-9a-f]{40}$/
// A branch with more own commits than this has work of its own, and its GitHub calls stay bounded by it.
const MAX_OWN_COMMITS = 10
// The environment of a merge rebuild: the system attributes file is off, on top of the clone's and the user's.
const MERGE_ENV = { GIT_ATTR_NOSYSTEM: '1' }

type GitHubBranch = { name: string; sha: string }
// A commit as GitHub lists it: its id first, then its parents' ids.
type CommitRow = string[]

const isId = (text: string | undefined): text is string => text !== undefined && HEX40.test(text)

/**
 * The trimmed output of `gh api <path> --jq <jq>`, or undefined when the call fails, is cut or throws. `accept`
 * names the media type to ask for, such as a file's raw content.
 */
export async function ghApi(
  $: EngineInterface,
  path: string,
  jq: string,
  isPaged = false,
  accept?: string,
): Promise<string | undefined> {
  try {
    const paging = isPaged ? ['--paginate'] : []
    const media = accept === undefined ? [] : ['-H', `Accept: ${accept}`]
    const run = await $.process.run(['gh', 'api', path, ...paging, ...media, '--jq', jq], {
      cwd: await $.session.cwd(),
      timeoutMs: 30_000,
    })
    return run.exitCode === 0 && !run.isStdoutTruncated ? run.stdout.trim() : undefined
  } catch {
    return undefined
  }
}

// The protected branches of the repo, each with the commit id GitHub reports for it. Any failure, or a line that
// is not `name sha` with a full commit id, reads as an empty list.
async function protectedBranches($: EngineInterface, repo: string): Promise<GitHubBranch[]> {
  const jq = String.raw`.[] | "\(.name) \(.commit.sha)"`
  const text = await ghApi($, `repos/${repo}/branches?protected=true`, jq, true)
  const branches: GitHubBranch[] = []
  for (const line of (text ?? '').split('\n')) {
    const match = /^(\S+) ([0-9a-f]{40})$/.exec(line)
    if (!match) return []
    branches.push({ name: match[1]!, sha: match[2]! })
  }
  return branches
}

// Whether a branch's active rules require a pull request, so its commits went through one. A protection that
// only blocks force pushes lets a commit in unreviewed. Rulesets are read first, then classic protection. Any
// failure is no.
export async function requiresPullRequest($: EngineInterface, repo: string, branch: string): Promise<boolean> {
  return (await rulesetRequiresPullRequest($, repo, branch)) || classicRequiresPullRequest($, repo, branch)
}

async function rulesetRequiresPullRequest($: EngineInterface, repo: string, branch: string): Promise<boolean> {
  const path = `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`
  const count = await ghApi($, path, '[.[] | select(.type == "pull_request")] | length')
  return count !== undefined && /^\d+$/.test(count) && Number(count) >= 1
}

// Classic protection counts when it requires a pull request, at any approval count, holds admins to it and names
// no one allowed to push past it, as a ruleset with no bypass list does. Reading it needs an admin token: without
// one GitHub refuses and the answer is no.
async function classicRequiresPullRequest($: EngineInterface, repo: string, branch: string): Promise<boolean> {
  const path = `repos/${repo}/branches/${encodeURIComponent(branch)}/protection`
  const reviews = '.required_pull_request_reviews'
  const noBypass = `([${reviews}.bypass_pull_request_allowances | .users[]?, .teams[]?, .apps[]?] | length == 0)`
  const jq = `${reviews} != null and .enforce_admins.enabled == true and ${noBypass}`
  return (await ghApi($, path, jq)) === 'true'
}

/**
 * The protected branches of `repo` whose rules require a pull request, each with its tip, leaving out `branch`
 * itself, since its own commits would prove themselves.
 */
export async function gatedBranches($: EngineInterface, repo: string, branch: string): Promise<GitHubBranch[]> {
  const gated: GitHubBranch[] = []
  for (const found of await protectedBranches($, repo)) {
    if (found.name.toLowerCase() === branch.toLowerCase()) continue
    if (await requiresPullRequest($, repo, found.name)) gated.push(found)
  }
  return gated
}

// The commit id GitHub reports at the tip of the branch, or undefined when GitHub has no such branch.
export async function tipOf($: EngineInterface, repo: string, branch: string): Promise<string | undefined> {
  const sha = await ghApi($, `repos/${repo}/branches/${encodeURIComponent(branch)}`, '.commit.sha')
  return isId(sha) ? sha : undefined
}

// The commits `head` has and `base` does not, as GitHub's compare lists them. Undefined when the list is cut
// (its total is larger than the commits it holds) or a line holds a malformed id.
async function commitsAbove(
  $: EngineInterface,
  repo: string,
  base: string,
  head: string,
): Promise<CommitRow[] | undefined> {
  const jq = String.raw`"\(.total_commits) \(.commits|length)", (.commits[] | ([.sha] + [.parents[].sha] | join(" ")))`
  const text = await ghApi($, `repos/${repo}/compare/${base}...${head}`, jq)
  const [header = '', ...lines] = (text ?? '').split('\n')
  const counts = /^(\d+) (\d+)$/.exec(header)
  if (!counts || counts[1] !== counts[2] || lines.length !== Number(counts[2])) return undefined
  const rows = lines.map(line => line.split(' '))
  return rows.every(row => row.every(id => HEX40.test(id))) ? rows : undefined
}

// The commits that no gated branch holds: the ones every gated branch's compare lists. Undefined when a compare
// fails, or when there are more of them than a bounded set of GitHub calls can check.
async function ownCommits(
  $: EngineInterface,
  repo: string,
  gated: readonly GitHubBranch[],
  head: string,
): Promise<CommitRow[] | undefined> {
  let own: CommitRow[] = []
  for (const [index, found] of gated.entries()) {
    const above = await commitsAbove($, repo, found.sha, head)
    if (above === undefined) return undefined
    own = index === 0 ? above : own.filter(row => above.some(other => other[0] === row[0]))
  }
  return own.length <= MAX_OWN_COMMITS ? own : undefined
}

/** Who answers for the tree of a commit, and for the tree of the commit two others fork from. */
type Trees = {
  of: (sha: string) => Promise<string | undefined>
  ofFork: (first: string, second: string) => Promise<string | undefined>
}

function gitHubTrees($: EngineInterface, repo: string): Trees {
  const of = (sha: string) => ghApi($, `repos/${repo}/git/commits/${sha}`, '.tree.sha')
  const ofFork = (first: string, second: string) =>
    ghApi($, `repos/${repo}/compare/${first}...${second}`, '.merge_base_commit.commit.tree.sha')
  return { of, ofFork }
}

function cloneTrees($: EngineInterface): Trees {
  const of = async (sha: string) => (await gitIn($, undefined, ['rev-parse', '--verify', `${sha}^{tree}`])).out
  const ofFork = async (first: string, second: string) => {
    const fork = (await gitIn($, undefined, ['merge-base', first, second])).out
    return isId(fork) ? of(fork) : undefined
  }
  return { of, ofFork }
}

// The options every git call that rebuilds a merge gets, placed before its subcommand: attributes come from the
// first parent's tree only, the clone's and the user's attribute files are off, and merge.default is git's built-in
// text, which mergeDriversAreBuiltIn guarantees no configured driver answers for.
function mergeGlobals(firstTree: string): string[] {
  return [
    `--attr-source=${firstTree}`,
    '-c',
    'core.attributesFile=/dev/null',
    '-c',
    'merge.default=text',
    '-c',
    'merge.renormalize=false',
  ]
}

// Whether a folder may hold an entry of this name, in any case. A folder that cannot be listed may.
async function mayHold($: EngineInterface, folder: string, name: string): Promise<boolean> {
  const entries = await $.fs.list(folder).catch(() => undefined)
  return entries === undefined || entries.some(entry => entry.name.toLowerCase() === name)
}

// Whether the clone's info attributes file holds only whitespace, or is not there. The file is opened by its path, as
// git opens it, so the file system resolves the name the same way for both, whatever its case. Only when that read
// fails are the folders listed, to tell a missing file from one that cannot be read, and their names are compared
// without case, so a name in other letters never passes for a missing file.
async function infoAttributesAreEmpty($: EngineInterface, folder: string): Promise<boolean> {
  const text = await $.fs.read(`${folder}/attributes`).catch(() => undefined)
  if (text !== undefined) return /^\s*$/.test(String(text))
  const parent = folder.slice(0, folder.lastIndexOf('/'))
  return !(await mayHold($, parent, 'info')) || !(await mayHold($, folder, 'attributes'))
}

// Whether git merges with its built-in drivers alone. A `merge.<name>.driver` in any config scope, the empty name
// included, takes a name before the built-ins, and an attribute the clone's info folder sets reaches every merge, so
// either one is no. A failed check is no too.
async function mergeDriversAreBuiltIn($: EngineInterface): Promise<boolean> {
  const drivers = await gitIn($, undefined, ['config', '--get-regexp', String.raw`^merge\..*\.driver$`])
  if (drivers.exitCode !== 1) return false
  const info = await gitIn($, undefined, ['rev-parse', '--path-format=absolute', '--git-path', 'info'])
  return info.exitCode === 0 && info.out !== '' && (await infoAttributesAreEmpty($, info.out))
}

// Whether git rebuilds a merge's tree from its two parents' trees and their merge base's tree, with no conflict.
// Only trees go to git, so the rebuild walks no history.
async function isGitMerge(
  $: EngineInterface,
  trees: Trees,
  merge: string,
  parents: readonly string[],
): Promise<boolean> {
  const [first = '', second = ''] = parents
  const mergeTree = await trees.of(merge)
  const firstTree = await trees.of(first)
  const secondTree = await trees.of(second)
  const baseTree = await trees.ofFork(first, second)
  if (!isId(mergeTree) || !isId(firstTree) || !isId(secondTree) || !isId(baseTree)) return false
  const args = ['merge-tree', '--write-tree', `--merge-base=${baseTree}`, firstTree, secondTree]
  const written = await gitIn($, undefined, args, { globals: mergeGlobals(firstTree), env: MERGE_ENV })
  return written.exitCode === 0 && written.out.split('\n')[0] === mergeTree
}

// Whether every own commit is a merge of exactly two parents, and git makes the same tree from them.
async function ownMergesAreGit($: EngineInterface, trees: Trees, own: CommitRow[]): Promise<boolean> {
  for (const row of own) {
    const [merge = '', ...parents] = row
    if (parents.length !== 2 || !(await isGitMerge($, trees, merge, parents))) return false
  }
  return true
}

/**
 * Whether `branch` in `repo` brings nothing new: every commit of the branch that no gated branch of `repo` holds is
 * a merge of two parents that git rebuilds from GitHub's trees. A cascade or a back-merge is that. The local checks
 * read the session's own clone.
 */
export async function bringsNothingNew($: EngineInterface, repo: string, branch: string): Promise<boolean> {
  const tip = await tipOf($, repo, branch)
  if (tip === undefined) return false
  const gated = await gatedBranches($, repo, branch)
  if (gated.length === 0 || !(await mergeDriversAreBuiltIn($))) return false
  const own = await ownCommits($, repo, gated, tip)
  return own !== undefined && (await ownMergesAreGit($, gitHubTrees($, repo), own))
}

// The commits of the clone's `tip` that no gated branch holds. Undefined when git cannot list them, as in a clone that
// lacks a gated branch's tip, or when there are more than a bounded set of merges to rebuild.
async function ownLocalCommits(
  $: EngineInterface, gated: readonly GitHubBranch[], tip: string,
): Promise<CommitRow[] | undefined> {
  const held = gated.map(found => `^${found.sha}`)
  const args = ['rev-list', '--parents', `--max-count=${MAX_OWN_COMMITS + 1}`, '--end-of-options', tip, ...held]
  const run = await gitIn($, undefined, args)
  const rows = run.out.split(/\r?\n/).filter(line => line !== '').map(line => line.split(' '))
  const isRead = run.exitCode === 0 && rows.every(row => row.every(isId))
  return isRead && rows.length <= MAX_OWN_COMMITS ? rows : undefined
}

/**
 * Whether `branch` in `repo` would bring nothing new once a push puts it at `tip`, a commit of the shell's clone: the
 * check of `bringsNothingNew`, on commits GitHub does not have yet, as when an open cascade takes `main` in again.
 */
export async function pushBringsNothingNew(
  $: EngineInterface, repo: string, branch: string, tip: string,
): Promise<boolean> {
  const gated = await gatedBranches($, repo, branch)
  if (gated.length === 0 || !(await mergeDriversAreBuiltIn($))) return false
  const own = await ownLocalCommits($, gated, tip)
  return own !== undefined && (await ownMergesAreGit($, cloneTrees($), own))
}
