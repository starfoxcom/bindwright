import type { EngineInterface } from 'claude-code'

import { gitIn } from './branch'

// Whether a PR from the session's branch brings nothing new (a cascade or a back-merge of a gated branch), and
// the `gh pr create` that opens exactly that branch. GitHub answers every question about history: the ids of
// its protected branches, the commits its compare lists against each one, and each merge's trees. Git only
// rebuilds a merge's tree from its parents' trees, so no local history, graft, replace ref or commit graph can
// change the answer. Any answer that is not a clean yes counts as no.

const HEX40 = /^[0-9a-f]{40}$/
// A branch with more own commits than this has work of its own, and its GitHub calls stay bounded by it.
const MAX_OWN_COMMITS = 10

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

// The GitHub repo `origin` points at, as `owner/repo`, read from an https, ssh:// or scp-style URL on
// github.com. Any other host or form is none.
const GITHUB_PREFIX = String.raw`(?:https://github\.com/|ssh://git@github\.com/|git@github\.com:)`
const GITHUB_REMOTE = new RegExp(String.raw`^${GITHUB_PREFIX}([\w.-]+)/([\w.-]+?)(?:\.git)?/?$`)

async function originRepo($: EngineInterface): Promise<string | undefined> {
  const origin = await gitIn($, undefined, ['remote', 'get-url', 'origin'])
  const match = origin.exitCode === 0 ? GITHUB_REMOTE.exec(origin.out) : null
  return match ? `${match[1]}/${match[2]}` : undefined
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
// request, and not the branch itself, since its own commit would prove itself. Their ids are GitHub's, so no
// local ref can stand in for them.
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
  const args = ['merge-tree', '--write-tree', `--merge-base=${baseTree}`, firstTree, secondTree]
  const written = await gitIn($, undefined, args)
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

// A word for a POSIX shell that reads back as exactly this text, whatever it holds.
const shellWord = (word: string) => `'${word.replace(/'/g, "'\\''")}'`

/**
 * The `gh pr create` that opens the session's branch when it brings nothing new, or undefined. The branch is named
 * with `--repo` and `--head`, so the PR opens exactly the branch that was checked, followed by `args` (each word
 * quoted). Every commit of the branch must be one a gated branch lacks, and every such commit a merge of two
 * parents that git rebuilds; a cascade or a back-merge is that.
 */
export async function freshPrCommand($: EngineInterface, args: readonly string[]): Promise<string | undefined> {
  const branch = await gitIn($, undefined, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (branch.exitCode !== 0 || !branch.out) return undefined
  const repo = await originRepo($)
  if (repo === undefined) return undefined
  const head = await tipOf($, repo, branch.out)
  if (head === undefined) return undefined
  const gated = await gatedBranches($, repo, branch.out)
  if (gated.length === 0) return undefined
  const own = await ownCommits($, repo, gated, head)
  if (own === undefined || !(await ownMergesAreGit($, repo, own))) return undefined
  const words = [shellWord(repo), '--head', shellWord(branch.out), ...args.map(shellWord)]
  return ['gh', 'pr', 'create', '--repo', ...words].join(' ')
}
