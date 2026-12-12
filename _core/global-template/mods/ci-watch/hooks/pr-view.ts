import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import type { RedPr } from './branch'

/** The trimmed stdout of a `gh` call, run in `cwd` when given. */
export async function gh($: EngineInterface, args: readonly string[], cwd?: string): Promise<string> {
  // `gh pr checks` exits non-zero while checks are pending; its JSON is still on stdout.
  const { stdout } = await $.process.run(['gh', ...args], { timeoutMs: 30_000, ...(cwd ? { cwd } : {}) })
  return stdout.trim()
}

// `gh` lists at most this many of a PR's commits, so a list this long may be cut and counts as unread.
const LISTED_COMMITS = 100
const COMMIT_ID = /^[0-9a-f]{7,64}$/i
const optionalText = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

// The fields `gh pr view` reports for a watched PR, or undefined when the read fails.
async function viewOf($: EngineInterface, w: Watch, fields: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await gh($, ['pr', 'view', String(w.number), '--repo', w.repo, '--json', fields]))
  } catch {
    return undefined
  }
}

/**
 * A watched PR's head branch and commits, read on every call: an amend, rebase or force-push replaces the
 * commits. Undefined when unread, so the caller holds the work.
 */
export async function prWorkOf($: EngineInterface, w: Watch): Promise<RedPr | undefined> {
  const view = await viewOf($, w, 'headRefName,commits')
  const listed = Array.isArray(view?.commits) ? view.commits : []
  const commits: unknown[] = listed.map((c: { oid?: unknown }) => c?.oid)
  const isListed = commits.length > 0 && commits.length < LISTED_COMMITS
  if (!isListed || !commits.every(c => typeof c === 'string' && COMMIT_ID.test(c))) return undefined
  const branch = optionalText(view?.headRefName)
  return branch === undefined ? undefined : { branch, commits: commits as string[] }
}

/** A watched PR as GitHub shows it now: its head branch and repo (`owner/name`), state, base branch and head. */
export type PrRefs = { branch: string; headRepo?: string; state?: string; base?: string; head?: string }

/** A watched PR's head branch and repo, state, base branch and head commit, or undefined when unread. */
export async function prRefsOf($: EngineInterface, w: Watch): Promise<PrRefs | undefined> {
  const fields = 'headRefName,headRepository,headRepositoryOwner,state,baseRefName,headRefOid'
  const view = await viewOf($, w, fields)
  const [branch, state, base, head] = [view?.headRefName, view?.state, view?.baseRefName, view?.headRefOid]
    .map(optionalText)
  const owner = optionalText((view?.headRepositoryOwner as { login?: unknown } | undefined)?.login)
  const name = optionalText((view?.headRepository as { name?: unknown } | undefined)?.name)
  const headRepo = owner && name ? `${owner}/${name}` : undefined
  return branch === undefined ? undefined : { branch, headRepo, state, base, head }
}

/** A PR's address as GitHub prints it, with its repo (`owner/name`) and number. */
export const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/

/** The PR of the folder's branch, or PR `number`; `inRepo` (owner/name) looks in that repo instead. */
export async function prOfBranch(
  $: EngineInterface,
  cwd?: string,
  number?: string,
  inRepo?: string,
): Promise<{ repo: string; number: number; headSha: string; state?: string; branch?: string } | undefined> {
  try {
    const where = [...(number ? [number] : []), ...(inRepo ? ['--repo', inRepo] : [])]
    const args = ['pr', 'view', ...where, '--json', 'number,url,headRefOid,state,headRefName']
    const view = JSON.parse(await gh($, args, cwd)) as {
      number: number
      url: string
      headRefOid: string
      state?: string
      headRefName?: string
    }
    const repo = PR_URL.exec(view.url)?.[1]
    const found = { repo, number: view.number, headSha: view.headRefOid, state: view.state, branch: view.headRefName }
    return repo ? { ...found, repo } : undefined
  } catch {
    return undefined
  }
}

/** Whether GitHub shows the PR merged or closed; false when the read fails. */
export async function isClosed($: EngineInterface, repo: string, number: number): Promise<boolean> {
  try {
    const view = JSON.parse(await gh($, ['pr', 'view', String(number), '--repo', repo, '--json', 'state']))
    return view.state === 'MERGED' || view.state === 'CLOSED'
  } catch {
    return false
  }
}

/** The PR's head commit, or '' when the read fails. */
export async function headOf($: EngineInterface, repo: string, number: number): Promise<string> {
  try {
    const view = JSON.parse(await gh($, ['pr', 'view', String(number), '--repo', repo, '--json', 'headRefOid']))
    return String(view.headRefOid ?? '')
  } catch {
    return ''
  }
}
