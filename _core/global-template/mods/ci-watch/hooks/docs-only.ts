import type { EngineInterface } from 'claude-code'

import { ghApi, tipOf } from './nothing-new'
import { changedFiles } from './update-pr'

// Whether a PR changes only files the review gate passes without a review: Markdown, images and fonts outside the
// paths it always reviews, the same rule as `triage` in the gate's `review_gate.py`. Such a PR, a session hand-off
// or a docs fix, brings no design to research. The files come from GitHub's compare of the base's tip with the head's,
// both sides of a rename, and the project's own always-reviewed globs from the base's gate settings, which the PR
// cannot write. Any answer that is not a clean yes is no.

const SKIPPABLE = /\.(md|png|jpe?g|gif|webp|ico|ttf|otf|woff2?)$/i
// The gate's scripts and guide, any `.claude/` folder, and the instructions a review or a session loads.
const ALWAYS_REVIEWED =
  /^\.github\/scripts\/|^\.github\/review-guide\.md$|(^|\/)\.claude\/|(^|\/)(CLAUDE(\.local)?|AGENTS|REVIEW)\.md$/i
const SETTINGS_NAME = 'review-gate.yml'
// A glob the gate accepts in `triage.always_review`: `*` crosses folders and a trailing `/` covers the folder.
const GLOB = /^[A-Za-z0-9._/*?-]{1,200}$/
const SETTING_LINE = /^( *)([a-z_]+):\s*(.*)$/

/**
 * The `triage.always_review` value of the gate settings text, its one pair of outer quotes taken off, or undefined
 * when a line is not one the gate reads, so a file the gate refuses grants nothing.
 */
function alwaysReviewValue(text: string): string | undefined {
  let section = ''
  let value = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#', 1)[0]!.trimEnd()
    if (line.trim() === '') continue
    const [, indent, key = '', rest = ''] = SETTING_LINE.exec(line) ?? []
    if (indent === undefined) return undefined
    if (indent === '') section = rest === '' ? key : ''
    else if (section === 'triage' && key === 'always_review') value = rest.trim()
  }
  return /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value
}

// A gate glob as a pattern over a lower-cased path.
function globPattern(glob: string): RegExp {
  const whole = glob.endsWith('/') ? `${glob}*` : glob
  const body = whole.replace(/\./g, '\\.').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${body}$`, 's')
}

/**
 * The project's always-reviewed globs at the base's tip: none when `.github/` holds no gate settings, undefined when
 * GitHub cannot say or a glob is not one the gate takes.
 */
async function projectGlobs($: EngineInterface, repo: string, sha: string): Promise<RegExp[] | undefined> {
  const listing = `.[] | select(.name == "${SETTINGS_NAME}" and .type == "file") | .sha`
  const blob = await ghApi($, `repos/${repo}/contents/.github?ref=${sha}`, listing)
  if (blob === undefined || blob === '') return blob === '' ? [] : undefined
  const text = await ghApi($, `repos/${repo}/git/blobs/${blob}`, '.content | gsub("\\n"; "") | @base64d')
  const value = text === undefined ? undefined : alwaysReviewValue(text)
  const globs = value?.split(',').map(glob => glob.trim()).filter(glob => glob !== '')
  return globs?.every(glob => GLOB.test(glob)) ? globs.map(glob => globPattern(glob.toLowerCase())) : undefined
}

/** Whether the PR from `head` into `base` of `repo` changes only files the review gate passes without a review. */
export async function changesOnlyDocs(
  $: EngineInterface,
  repo: string,
  base: string,
  head: string,
): Promise<boolean> {
  const baseTip = await tipOf($, repo, base)
  const headTip = await tipOf($, repo, head)
  if (baseTip === undefined || headTip === undefined) return false
  const files = await changedFiles($, `repos/${repo}/compare/${baseTip}...${headTip}`, true)
  const paths = files?.flatMap(file => file.paths) ?? []
  if (paths.length === 0 || !paths.every(path => SKIPPABLE.test(path) && !ALWAYS_REVIEWED.test(path))) return false
  const globs = await projectGlobs($, repo, baseTip)
  return globs !== undefined && !paths.some(path => globs.some(glob => glob.test(path.toLowerCase())))
}
