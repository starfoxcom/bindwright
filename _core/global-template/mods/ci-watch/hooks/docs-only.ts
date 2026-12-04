import type { EngineInterface } from 'claude-code'

import { ghApi, tipOf } from './nothing-new'
import { changedFiles } from './update-pr'

// Whether a PR changes only files the review gate passes without a review: Markdown, images and fonts outside the
// paths it always reviews, the same rule as `triage` in the gate's `review_gate.py`. Such a PR, a session hand-off
// or a docs fix, brings no design to research. The files come from GitHub's compare of the base's tip with the head's,
// both sides of a rename, and the project's own always-reviewed globs from the base's gate settings, which the PR
// cannot write. Whatever this copy cannot read exactly as the gate does is no: a base without the gate's own script
// and settings, a path past the portable file name set, settings text past printable ASCII, tabs and line
// breaks, and any failed read.

const SKIPPABLE = /\.(md|png|jpe?g|gif|webp|ico|ttf|otf|woff2?)$/i
// The gate's scripts and guide, any `.claude/` folder, and the instructions a review or a session loads.
const ALWAYS_REVIEWED =
  /^\.github\/scripts\/|^\.github\/review-guide\.md$|(^|\/)\.claude\/|(^|\/)(CLAUDE(\.local)?|AGENTS|REVIEW)\.md$/i
const SETTINGS_NAME = 'review-gate.yml'
const GATE_SCRIPT = 'review_gate.py'
// The portable file name set: the gate folds case with Python's casefold, and its workflow rewrites a path with a
// leading space or a line break, which no JavaScript call matches.
const PLAIN_PATH = /^[A-Za-z0-9._/-]+$/
// A glob the gate accepts in `triage.always_review`: `*` crosses folders and a trailing `/` covers the folder.
const GLOB = /^[A-Za-z0-9._/*?-]{1,200}$/
const SETTING_LINE = /^( *)([a-z_]+):\s*(.*)$/

/**
 * The `triage.always_review` value of the gate settings text, its one pair of outer quotes taken off. Undefined when
 * a line is not `key: value` or the text holds anything but printable ASCII, tabs and line breaks: the gate's
 * reader splits lines and trims whitespace on more characters than JavaScript does. A file the gate refuses for
 * another reason fails the gate itself on every PR.
 */
function alwaysReviewValue(text: string): string | undefined {
  const lines = text.replace(/\r\n/g, '\n')
  if (/[^\t\n\x20-\x7e]/.test(lines)) return undefined
  let section = ''
  let value = ''
  for (const raw of lines.split('\n')) {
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

// The id of the file `name` in the folder `folder` at a commit, or undefined when it has none or GitHub cannot say.
async function fileIdAt($: EngineInterface, repo: string, folder: string, name: string, sha: string) {
  const listing = `.[] | select(.name == "${name}" and .type == "file") | .sha`
  const id = await ghApi($, `repos/${repo}/contents/${folder}?ref=${sha}`, listing)
  return id === '' ? undefined : id
}

/**
 * The project's always-reviewed globs at the base's tip, or undefined when the base lacks the gate's script or its
 * settings, so the gate would read another branch's, when GitHub cannot say, or when a glob is not one the gate takes.
 */
async function projectGlobs($: EngineInterface, repo: string, sha: string): Promise<RegExp[] | undefined> {
  if ((await fileIdAt($, repo, '.github/scripts', GATE_SCRIPT, sha)) === undefined) return undefined
  const blob = await fileIdAt($, repo, '.github', SETTINGS_NAME, sha)
  if (blob === undefined) return undefined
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
  const isDoc = (path: string) => PLAIN_PATH.test(path) && SKIPPABLE.test(path) && !ALWAYS_REVIEWED.test(path)
  if (paths.length === 0 || !paths.every(isDoc)) return false
  const globs = await projectGlobs($, repo, baseTip)
  return globs !== undefined && !paths.some(path => globs.some(glob => glob.test(path.toLowerCase())))
}
