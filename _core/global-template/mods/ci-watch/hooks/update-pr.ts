import type { EngineInterface } from 'claude-code'

import { ghApi, requiresPullRequest, tipOf } from './nothing-new'

// Whether a PR lands the rest of a Bindwright update whose helper pin already landed in a PR of its own: the update
// skill splits an update that moves `.bindwright/helper.json` that way, and the pin's PR carried the research. Every
// answer comes from GitHub. The base requires a pull request, so its pin went through one; the head holds the base's
// tip; the head's bind record moves to the version the base's pin names, from another one; and every file the PR
// changes is the bind record or a file the record names on either side. Any answer that is not a clean yes is no.

const PIN = '.bindwright/helper.json'
const RECORD = '.bindwright/pristine.json'
// A large bind record comes whole only as raw content.
const RAW = 'application/vnd.github.raw'
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/
// GitHub's compare lists at most this many files, so a list this long may be cut.
const MAX_FILES = 300

type BindRecord = { version: string; paths: ReadonlySet<string> }

// A file's JSON at a commit, read through `jq`, or undefined on any failure.
function readAt($: EngineInterface, repo: string, path: string, sha: string, jq: string) {
  return ghApi($, `repos/${repo}/contents/${path}?ref=${sha}`, jq, false, RAW)
}

// The helper version the pin at a commit names, or undefined.
async function pinnedVersion($: EngineInterface, repo: string, sha: string): Promise<string | undefined> {
  const version = await readAt($, repo, PIN, sha, '.version')
  return version !== undefined && VERSION.test(version) ? version : undefined
}

// The version and recorded paths of the bind record at a commit, or undefined.
async function bindRecord($: EngineInterface, repo: string, sha: string): Promise<BindRecord | undefined> {
  const text = await readAt($, repo, RECORD, sha, '.version, (.files | keys[])')
  const [version = '', ...paths] = (text ?? '').split('\n')
  return VERSION.test(version) ? { version, paths: new Set(paths) } : undefined
}

// The paths the head changes against the base, a rename's old path included, when the head holds the base's tip
// and GitHub listed every file. Undefined otherwise.
async function changedPaths(
  $: EngineInterface,
  repo: string,
  baseTip: string,
  headTip: string,
): Promise<string[] | undefined> {
  const header = String.raw`"\(.status) \(.behind_by) \(.files | length)"`
  const jq = `${header}, (.files[] | .filename, (.previous_filename // empty))`
  const text = await ghApi($, `repos/${repo}/compare/${baseTip}...${headTip}`, jq)
  const [header = '', ...paths] = (text ?? '').split('\n')
  const counts = /^ahead 0 (\d+)$/.exec(header)
  return counts && Number(counts[1]) < MAX_FILES ? paths : undefined
}

/**
 * Whether a PR from `head` into `base` of `repo` lands the rest of a Bindwright update whose helper pin `base`
 * already holds: every file it changes is the bind record or one the record names, and the record moves to the
 * pinned version.
 */
export async function finishesAnUpdate(
  $: EngineInterface,
  repo: string,
  base: string,
  head: string,
): Promise<boolean> {
  if (!(await requiresPullRequest($, repo, base))) return false
  const baseTip = await tipOf($, repo, base)
  const headTip = await tipOf($, repo, head)
  if (baseTip === undefined || headTip === undefined) return false
  const paths = await changedPaths($, repo, baseTip, headTip)
  const pinned = paths && (await pinnedVersion($, repo, baseTip))
  const before = pinned && (await bindRecord($, repo, baseTip))
  if (!paths || !pinned || !before || before.version === pinned) return false
  const after = await bindRecord($, repo, headTip)
  if (after?.version !== pinned) return false
  return paths.every(path => path === RECORD || after.paths.has(path) || before.paths.has(path))
}
