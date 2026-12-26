import type { EngineInterface } from 'claude-code'

import { isDocEdit, keptText, type Listed, type ReadText, textAt } from './bind-reads'
import { ghApi } from './nothing-new'
import { UPSTREAM } from './pin-pr'

// Whether a PR brings the routine review's workflow to the newest Bindwright release's own text and otherwise only
// edits Markdown docs in place. An update may merge that file before the rest, when no bind record on a protected
// branch holds its text yet, so it is compared with the template the release was built from. The template leaves one
// line open, the branches the review runs for, and that line must be the base's own, unchanged. The base's copy must
// be one a release wrote, so replacing a workflow the project edited, which drops those edits, keeps the research.

const WORKFLOW = '.github/workflows/claude-code-review.yml'
const TEMPLATE = `_core/project-template/${WORKFLOW}.template`
const TAG = /^v\d+\.\d+\.\d+$/
// The blocks of the template a project's answers choose between, one after the other.
const CHOICE = /(?:<!-- TOGGLE:\S+ START -->\n[^]*?<!-- TOGGLE:\S+ END -->\n)+/
const PLACEHOLDER = /\{\{[A-Z_]+\}\}/
const BRANCHES = /^ +branches: \[[^\]\n]*\]\n$/

function isReleaseText(template: string, base: string, head: string): boolean {
  const [before, after, ...more] = template.split(CHOICE)
  if (before === undefined || after === undefined || more.length > 0) return false
  if (PLACEHOLDER.test(before) || PLACEHOLDER.test(after)) return false
  const line = head.slice(before.length, -after.length)
  return BRANCHES.test(line) && base.includes(`\n${line}`) && head === before + line + after
}

// Whether the base's copy is, to the character, what its bind record keeps for it: the text the last update wrote, or
// the one that update held back for a later PR.
async function isUnedited($: EngineInterface, repo: string, baseTip: string, base: string): Promise<boolean> {
  if ((await keptText($, repo, { key: 'files', recordTip: baseTip }, WORKFLOW)) === base) return true
  return (await keptText($, repo, { key: 'held', recordTip: baseTip }, WORKFLOW)) === base
}

/**
 * Whether `listed` modifies the routine review's workflow, from a text the base's bind record keeps to exactly the
 * newest published release's text as `textOf` reads it at the head, beside nothing but Markdown docs edited in place.
 */
export async function landsReleaseWorkflow(
  $: EngineInterface, repo: string, baseTip: string, textOf: ReadText, listed: readonly Listed[],
): Promise<boolean> {
  const workflow = listed.find(({ paths }) => paths[0] === WORKFLOW)
  if (workflow?.status !== 'modified' || !listed.every(file => file === workflow || isDocEdit(file))) return false
  const tag = await ghApi($, `repos/${UPSTREAM}/releases/latest`, '.tag_name')
  if (tag === undefined || !TAG.test(tag)) return false
  const template = await textAt($, UPSTREAM, TEMPLATE, tag)
  const base = await textAt($, repo, WORKFLOW, baseTip)
  const head = await textOf(workflow)
  if (template === undefined || base === undefined || head === undefined) return false
  return isReleaseText(template, base, head) && isUnedited($, repo, baseTip, base)
}
