import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import type { RedPr } from './branch'

/** The trimmed stdout of a `gh` call, run in `cwd` when given. */
export async function gh($: EngineInterface, args: readonly string[], cwd?: string): Promise<string> {
  // `gh pr checks` exits non-zero while checks are pending; its JSON is still on stdout.
  const { stdout } = await $.process.run(['gh', ...args], { timeoutMs: 30_000, ...(cwd ? { cwd } : {}) })
  return stdout.trim()
}

/** A watched PR as GitHub shows it now: its head branch and commits, its state, its base branch and head commit. */
export type PrWork = RedPr & { state?: string; base?: string; head?: string }

// `gh` lists at most this many of a PR's commits, so a list this long may be cut and counts as unread.
const LISTED_COMMITS = 100
const COMMIT_ID = /^[0-9a-f]{7,64}$/i
const optionalText = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

/**
 * A watched PR's head branch, commits, state, base branch and head commit, read on every call: an amend, rebase or
 * force-push replaces the commits. Undefined when unread, so the caller holds the work.
 */
export async function prWorkOf($: EngineInterface, w: Watch): Promise<PrWork | undefined> {
  try {
    const fields = 'headRefName,commits,state,baseRefName,headRefOid'
    const view = JSON.parse(await gh($, ['pr', 'view', String(w.number), '--repo', w.repo, '--json', fields]))
    const commits: unknown[] = Array.isArray(view.commits) ? view.commits.map((c: { oid?: unknown }) => c?.oid) : []
    const isListed = commits.length > 0 && commits.length < LISTED_COMMITS
    if (!isListed || !commits.every(c => typeof c === 'string' && COMMIT_ID.test(c))) return undefined
    const branch = optionalText(view.headRefName)
    if (branch === undefined) return undefined
    const [state, base, head] = [view.state, view.baseRefName, view.headRefOid].map(optionalText)
    return { branch, commits: commits as string[], state, base, head }
  } catch {
    return undefined
  }
}
