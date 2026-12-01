import type { EngineInterface } from 'claude-code'

import { gitIn } from './branch'

// Whether a PR from a named branch of a named GitHub repo brings nothing new to that repo's gated branches (a
// cascade or a back-merge), and the commit id that proves it. Every question about history goes to GitHub: the
// ids of its protected branches, the commits each compare lists, and each merge's trees. Git only rebuilds a
// merge's tree from its parents' trees, with the first parent's tree as the only source of attributes and
// git's own merge drivers, so a path with a custom driver is no proof. No local history, graft, replace ref or
// commit graph can change the answer, and any answer that is not a clean yes counts as no.

const HEX40 = /^[0-9a-f]{40}$/
// A branch with more own commits than this has work of its own, and its GitHub calls stay bounded by it.
const MAX_OWN_COMMITS = 10
// The merge attribute values git's own drivers answer to, as `git check-attr merge` prints them.
const GIT_DRIVERS = new Set(['unspecified', 'set', 'unset', 'text', 'binary', 'union'])

type GitHubBranch = { name: string; sha: string }
// A commit as GitHub lists it: its id first, then its parents' ids.
type CommitRow = string[]

const isId = (text: string | undefined): text is string => text !== undefined && HEX40.test(text)

// The trimmed output of `gh api <path> --jq <jq>`, or undefined when the call fails, is cut or throws.
async function ghApi($: EngineInterface, path: string, jq: string, isPaged = false): Promise<string | undefined> {
  try {
    const paging = isPaged ? ['--paginate'] : []
    const run = await $.process.run(['gh', 'api', path, ...paging, '--jq', jq], {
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
// only blocks force pushes lets a commit in unreviewed. Only rulesets say so: classic protection needs an admin
// token to read, so a repo that uses only classic protection gets no exemption. Any failure is no.
async function requiresPullRequest($: EngineInterface, repo: string, branch: string): Promise<boolean> {
  const path = `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`
  const count = await ghApi($, path, '[.[] | select(.type == "pull_request")] | length')
  return count !== undefined && /^\d+$/.test(count) && Number(count) >= 1
}

// The protected branches whose commits are compared with the branch's tip: those with a rule requiring a pull
// request, and not the branch itself, since its own commit would prove itself.
async function gatedBranches($: EngineInterface, repo: string, branch: string): Promise<GitHubBranch[]> {
  const gated: GitHubBranch[] = []
  for (const found of await protectedBranches($, repo)) {
    if (found.name.toLowerCase() === branch.toLowerCase()) continue
    if (await requiresPullRequest($, repo, found.name)) gated.push(found)
  }
  return gated
}

// The commit id GitHub reports at the tip of the branch, or undefined when GitHub has no such branch.
async function tipOf($: EngineInterface, repo: string, branch: string): Promise<string | undefined> {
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

// The tree id GitHub reports for a commit, or undefined.
async function treeOf($: EngineInterface, repo: string, sha: string): Promise<string | undefined> {
  const tree = await ghApi($, `repos/${repo}/git/commits/${sha}`, '.tree.sha')
  return isId(tree) ? tree : undefined
}

// The options every git call that rebuilds a merge gets, placed before its subcommand: attributes come from the
// first parent's tree only, the user's and the repo's attribute files are off, and text is the default driver.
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

// Every path in the given trees, read NUL-separated so no name is quoted or trimmed. Undefined on a failure or
// when the trees hold no path.
async function pathsOf(
  $: EngineInterface,
  trees: readonly string[],
  globals: readonly string[],
): Promise<string[] | undefined> {
  const paths = new Set<string>()
  for (const tree of trees) {
    const listed = await gitIn($, undefined, ['ls-tree', '-r', '-z', '--name-only', tree], { globals, isRaw: true })
    if (listed.exitCode !== 0) return undefined
    for (const path of listed.out.split('\0')) if (path !== '') paths.add(path)
  }
  return paths.size > 0 ? [...paths] : undefined
}

// Whether every path of the merge and its parents has one of git's own merge drivers. A custom driver would make
// merge-tree rebuild a hand-edited merge, so one path with another driver, or no clean answer, is no.
async function usesGitDrivers($: EngineInterface, trees: readonly string[], firstTree: string): Promise<boolean> {
  const globals = mergeGlobals(firstTree)
  const paths = await pathsOf($, trees, globals)
  if (paths === undefined) return false
  const input = paths.map(path => `${path}\0`).join('')
  const args = ['check-attr', '-z', '--stdin', 'merge']
  const checked = await gitIn($, undefined, args, { globals, input, isRaw: true })
  // `-z` prints `<path> NUL merge NUL <value> NUL` for each path, in the order given.
  const fields = checked.out.split('\0')
  if (checked.exitCode !== 0 || fields.length !== paths.length * 3 + 1) return false
  return paths.every((path, index) => {
    const [named, attribute, value = ''] = fields.slice(index * 3, index * 3 + 3)
    return named === path && attribute === 'merge' && GIT_DRIVERS.has(value)
  })
}

// Whether git rebuilds a merge's tree from its two parents' trees and their merge base's tree, with no conflict.
// Only trees go to git, so it walks no history; the merge base's tree comes from GitHub.
async function isGitMerge(
  $: EngineInterface,
  repo: string,
  merge: string,
  parents: readonly string[],
): Promise<boolean> {
  const [first = '', second = ''] = parents
  const mergeTree = await treeOf($, repo, merge)
  const firstTree = await treeOf($, repo, first)
  const secondTree = await treeOf($, repo, second)
  const baseTree = await ghApi($, `repos/${repo}/compare/${first}...${second}`, '.merge_base_commit.commit.tree.sha')
  if (!isId(mergeTree) || !isId(firstTree) || !isId(secondTree) || !isId(baseTree)) return false
  if (!(await usesGitDrivers($, [mergeTree, firstTree, secondTree], firstTree))) return false
  const args = ['merge-tree', '--write-tree', `--merge-base=${baseTree}`, firstTree, secondTree]
  const written = await gitIn($, undefined, args, { globals: mergeGlobals(firstTree) })
  return written.exitCode === 0 && written.out.split('\n')[0] === mergeTree
}

// Whether every own commit is a merge of exactly two parents, and git makes the same tree from them.
async function ownMergesAreGit($: EngineInterface, repo: string, own: CommitRow[]): Promise<boolean> {
  for (const row of own) {
    const [merge = '', ...parents] = row
    if (parents.length !== 2 || !(await isGitMerge($, repo, merge, parents))) return false
  }
  return true
}

/**
 * The commit id GitHub reports for `branch` in `repo`, when every commit of the branch is one a gated branch of
 * `repo` lacks, and every such commit is a merge of two parents that git rebuilds from GitHub's trees. Undefined
 * otherwise. A cascade or a back-merge is that. The merge-tree run reads the trees of the session's own clone.
 */
export async function freshTip($: EngineInterface, repo: string, branch: string): Promise<string | undefined> {
  const tip = await tipOf($, repo, branch)
  if (tip === undefined) return undefined
  const gated = await gatedBranches($, repo, branch)
  if (gated.length === 0) return undefined
  const own = await ownCommits($, repo, gated, tip)
  if (own === undefined || !(await ownMergesAreGit($, repo, own))) return undefined
  return tip
}
