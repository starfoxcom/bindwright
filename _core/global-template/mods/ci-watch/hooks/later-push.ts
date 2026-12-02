import type { EngineInterface } from 'claude-code'

import type { Watch } from '../types'
import { commandSteps, gitIn, mayBeOn, type WorkStep } from './branch'
import { prWorkOf, type PrWork } from './pr-view'
import { hasCommitStep } from './plain'

// Which open PRs of this session a push changes. A PR's own work is its diff from where it leaves its base to its
// head, read as git's patch ID: line numbers and whitespace do not count, so a push that only merges the base in or
// rebases the work cleanly leaves it as it was. The local branch the push sends is compared with the head GitHub
// shows. Any answer that is not a clean "the same" counts as a change.

// The PR's own diff with no context lines, so base changes next to the work do not move its patch ID.
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '-U0']

// The patch ID of the diff from where `tip` leaves `base` to `tip`, or undefined when git cannot read it, as for a
// commit this clone lacks. An empty diff has the empty patch ID.
async function patchId(
  $: EngineInterface, folder: string | undefined, base: string, tip: string,
): Promise<string | undefined> {
  const diff = await gitIn($, folder, [...DIFF, `${base}...${tip}`, '--'])
  if (diff.exitCode !== 0) return undefined
  if (diff.out === '') return ''
  const id = await gitIn($, folder, ['patch-id', '--stable'], { stdin: `${diff.out}\n` })
  return id.exitCode === 0 ? (id.out.split(/\s/)[0] ?? '') : undefined
}

// Whether the PR's local branch in the push's folder holds the same own work as its head on GitHub. A push that
// also commits carries work the branch does not hold yet, so it counts as a change.
async function isSameWork(
  $: EngineInterface, pr: PrWork, steps: readonly WorkStep[] | null, command: string,
): Promise<boolean> {
  if (steps === null || steps.length !== 1 || hasCommitStep(command) || !pr.base || !pr.head) return false
  const folder = steps[0]!.folder
  const local = await patchId($, folder, pr.base, `refs/heads/${pr.branch}`)
  return local !== undefined && local === (await patchId($, folder, pr.base, pr.head))
}

/**
 * The open PRs of `watches`, as `owner/repo#number`, whose own work a main-session push may change. A PR the
 * push cannot carry (another branch, holding none of its commits) is left out; one GitHub or git cannot read is in.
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
    if (pr && !(await mayBeOn($, pr, steps, command))) continue
    if (!pr || !(await isSameWork($, pr, steps, command))) changed.push(key)
  }
  return changed
}
