import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import { commandSteps, gitIn, mayBeOn, mayPushElsewhere, type WorkStep } from './branch'
import { tipOf } from './nothing-new'
import { prWorkOf, type PrWork } from './pr-view'
import { hasCommitStep } from './plain'

// Which open PRs of this session a push changes. A PR's own work is its diff from where it leaves its base branch,
// at the tip GitHub shows now, to its head, read as git's patch ID: line numbers and whitespace do not count, so a
// push that only merges the base in leaves it as it was, while the context lines keep where each change sits. The
// local branch the push sends is compared with the head GitHub shows. Any answer that is not a clean "the same"
// counts as a change.

// The PR's own diff with git's default context lines, so moved work changes its patch ID. Full blob ids let the
// patch ID tell two versions of a binary file apart.
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--full-index']
const PATCH_ID = /^[0-9a-f]{40,64}$/

// The patch ID of the diff from where `tip` leaves `base` to `tip`, or undefined when git cannot read it, as for a
// commit this clone lacks. An empty diff has the empty patch ID.
async function patchId(
  $: EngineInterface, folder: string | undefined, base: string, tip: string,
): Promise<string | undefined> {
  const diff = await gitIn($, folder, [...DIFF, `${base}...${tip}`, '--'])
  if (diff.exitCode !== 0) return undefined
  if (diff.out === '') return ''
  const id = await gitIn($, folder, ['patch-id', '--stable'], { stdin: `${diff.out}\n` })
  const first = id.out.split(/\s/)[0] ?? ''
  return id.exitCode === 0 && PATCH_ID.test(first) ? first : undefined
}

// Whether the PR's local branch in the push's folder holds the same own work as its head on GitHub. A push that
// also commits carries work the branch does not hold yet, and one the config may send from another branch to the
// PR's, such as under `push.default=upstream`, may carry another branch's work, so both count as a change.
async function isSameWork(
  $: EngineInterface, repo: string, pr: PrWork, steps: readonly WorkStep[] | null, command: string,
): Promise<boolean> {
  if (steps === null || steps.length !== 1 || hasCommitStep(command) || !pr.base || !pr.head) return false
  const folder = steps[0]!.folder
  const baseTip = await tipOf($, repo, pr.base)
  if (baseTip === undefined || (await mayPushElsewhere($, folder))) return false
  const local = await patchId($, folder, baseTip, `refs/heads/${pr.branch}`)
  return local !== undefined && local === (await patchId($, folder, baseTip, pr.head))
}

// Whether a plain push from `folder` cannot reach the PR: the clone lacks its head commit, so the push could move
// the PR's branch only by force, and no push setting forces or redirects it. `rev-parse --verify --quiet` exits 1
// for a commit the clone lacks; any other answer keeps the PR in.
async function cannotReach($: EngineInterface, pr: PrWork, steps: readonly WorkStep[] | null): Promise<boolean> {
  if (steps === null || steps.length !== 1 || !pr.head) return false
  const folder = steps[0]!.folder
  const head = await gitIn($, folder, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${pr.head}^{commit}`])
  return head.exitCode === 1 && !(await mayPushElsewhere($, folder))
}

/**
 * The open PRs of `watches`, as `owner/repo#number`, whose own work a main-session push may change. A PR the
 * push cannot carry (another branch holding none of its commits, or a clone that lacks its head) is left out; one
 * GitHub or git cannot read is in.
 */
export async function prsChangedBy(
  $: EngineInterface, watches: readonly Watch[], command: string, isPowerShell: boolean,
): Promise<string[]> {
  const steps = commandSteps(command, isPowerShell)
  const changed: string[] = []
  for (const w of watches) {
    const key = `${w.repo}#${w.number}`
    if (changed.includes(key)) continue
    const pr = await prWorkOf($, w)
    if (pr?.state === 'MERGED' || pr?.state === 'CLOSED') continue
    if (pr && ((await cannotReach($, pr, steps)) || !(await mayBeOn($, pr, steps, command)))) continue
    if (!pr || !(await isSameWork($, w.repo, pr, steps, command))) changed.push(key)
  }
  return changed
}
