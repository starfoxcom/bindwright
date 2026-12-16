import type { EngineInterface, Register } from 'claude-code'

// A skill can declare the steps its run must show, in `~/.claude/skill-contracts.json`:
//   { "<project folder>" | "*": { "<skill>": [
//     { "step", "match", "tools"?, "orCleanTree"?, "orFile"? } ] } }
// `match` is a regex tested against a successful tool call's input (as JSON); `tools`
// limits which tools count. `orCleanTree` also counts the step as done when the project's
// git working tree is clean as the turn ends: a commit step, for a run whose work already
// landed through merged pull requests. `orFile`, a regex on a file name, also counts it as
// done when a file in the project's root folder with a matching name was modified since the
// run started and a tool call of the run named it: a hand-off renamed from the last one.
// When the turn that ran the skill ends with steps unseen, the session gets ONE follow-up
// turn naming them, to do them or say why they do not apply. Skills with no contract are
// left alone.

export type Step = { step: string; match: string; tools?: string[]; orCleanTree?: boolean; orFile?: string }
export type Contracts = Record<string, Record<string, Step[]>>

/** What `git status` showed of the project's working tree as the turn ended. */
type Tree = 'clean' | 'dirty' | 'unread'

type Run = {
  skill: string
  steps: Step[]
  seen: Set<number>
  isFollowedUp: boolean
  tree?: Tree
  /** When the run started, in `$.clock.now()`'s milliseconds, as file modification times count. */
  startedAt: number
  /** The run's successful tool inputs as JSON, kept only while a step has an `orFile`. */
  inputs: string[]
}

// The skills of the Skill tool calls in flight, the main session's and its subagents' kept apart.
type InFlight = { main: string[]; agent: string[] }
const live: { run?: Run; inFlight: InFlight } = { inFlight: { main: [], agent: [] } }

// The engine's skill.prompt event does not say whose loop expands the prompt, so it is told apart by
// the skill named in the Skill calls in flight: a main-session call for it, or no call for it at all
// (a typed /name), starts a run; a subagent's call for it alone does not. Left out: a /name typed
// while a subagent's Skill call expands the very same skill; that one run is missed.
export function isMainSkill(inFlight: InFlight, skill: string): boolean {
  return inFlight.main.includes(skill) || !inFlight.agent.includes(skill)
}

export function skillName(input: unknown): string {
  return String((input as { skill?: unknown }).skill ?? '').replace(/^\//, '')
}

export function missingSteps(run: Run): Step[] {
  return run.steps.filter((step, index) => !run.seen.has(index))
}

export function markSeen(run: Run, tool: string, input: string): void {
  run.steps.forEach((step, index) => {
    if (run.seen.has(index)) return
    if (step.tools && !step.tools.includes(tool)) return
    try {
      if (new RegExp(step.match, 'i').test(input)) run.seen.add(index)
    } catch {
      // A broken pattern never blocks; the step simply never shows as seen.
    }
  })
}

const TREE_NOTE: Record<Tree, string> = {
  clean: '',
  dirty: ' (the working tree still has uncommitted changes)',
  unread: ' (the working tree could not be read)',
}

export function followUpText(run: Run): string {
  const note = (step: Step) => (step.orCleanTree && run.tree ? TREE_NOTE[run.tree] : '')
  const steps = missingSteps(run).map(step => step.step + note(step))
  return (
    `[skill-check] /${run.skill} is not finished: no sign of ${steps.join('; ')}. Do these now, or say ` +
    `plainly why each one does not apply this time.`
  )
}

async function contractsFor($: EngineInterface, skill: string): Promise<Step[] | undefined> {
  const value = await $.env.get('CLAUDE_CONFIG_DIR')
  // An empty value counts as unset, so the path never starts at the root of the drive.
  const configured = value || undefined
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  try {
    const path = `${configured ?? `${home}/.claude`}/skill-contracts.json`.replaceAll('\\', '/')
    const all = JSON.parse(String(await $.fs.read(path))) as Contracts
    const folder = (
      (await $.session.root()).replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? ''
    ).toLowerCase()
    return all[folder]?.[skill] ?? all['*']?.[skill]
  } catch {
    return undefined
  }
}

// Read at the turn's end, not from a `git status` the run made: the tree may change after that call. Untracked files
// and changed submodules count as changes whatever the person's git config hides; ignored files, like a hand-off
// file, do not.
const STATUS = ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none']

async function readTreeIn($: EngineInterface, folder: string): Promise<Tree> {
  try {
    const run = await $.process.run(['git', '-C', folder, ...STATUS], { cwd: folder, timeoutMs: 10_000 })
    if (run.exitCode !== 0) return 'unread'
    return run.stdout.trim() === '' && !run.isStdoutTruncated ? 'clean' : 'dirty'
  } catch {
    return 'unread'
  }
}

// The project's root, and the folder the shell's last `cd` left the session in, which may be a worktree of its own:
// clean only when every one of them is.
async function readTree($: EngineInterface): Promise<Tree> {
  try {
    const folders = new Set([await $.session.root(), await $.session.cwd()])
    const trees = await Promise.all([...folders].map(folder => readTreeIn($, folder)))
    return trees.find(tree => tree === 'dirty') ?? trees.find(tree => tree === 'unread') ?? 'clean'
  } catch {
    return 'unread'
  }
}

async function settleByTree($: EngineInterface, run: Run): Promise<void> {
  if (!missingSteps(run).some(step => step.orCleanTree)) return
  run.tree = await readTree($)
  if (run.tree !== 'clean') return
  run.steps.forEach((step, index) => {
    if (step.orCleanTree) run.seen.add(index)
  })
}

async function settleByFile($: EngineInterface, run: Run): Promise<void> {
  const waiting = run.steps.flatMap((step, index) => (step.orFile && !run.seen.has(index) ? [index] : []))
  if (waiting.length === 0) return
  let names: string[]
  try {
    const entries = await $.fs.list(await $.session.root())
    const fresh = entries.filter(entry => entry.kind === 'file' && entry.mtimeMs >= run.startedAt)
    names = fresh.map(entry => entry.name)
  } catch {
    return
  }
  // Git stamps the time on every file a checkout or merge writes, so a fresh file counts only
  // when one of the run's own tool calls named it.
  const named = names.filter(name => run.inputs.some(input => input.includes(name)))
  for (const index of waiting) {
    try {
      const pattern = new RegExp(run.steps[index]?.orFile ?? '', 'i')
      if (named.some(name => pattern.test(name))) run.seen.add(index)
    } catch {
      // A broken pattern never blocks; the step simply never shows as seen.
    }
  }
}

async function startRun($: EngineInterface, skill: string): Promise<void> {
  const steps = await contractsFor($, skill)
  if (!steps || steps.length === 0) {
    live.run = undefined
    return
  }
  live.run = { skill, steps, seen: new Set(), isFollowedUp: false, startedAt: await $.clock.now(), inputs: [] }
}

export const register: Register = on => {
  // A run starts where a skill's prompt is expanded: `/name` and the Skill tool alike. Hooking
  // every command instead would put this mod's name on each command's reply.
  on('skill.prompt', async ($, e, next) => {
    const result = await next(e)
    if (isMainSkill(live.inFlight, e.skill)) await startRun($, e.skill)
    return result
  })

  on('tool.call', async ($, e, next) => {
    // A Skill call expands its prompt inside this call: its skill is held while it runs (see isMainSkill).
    if (e.tool === 'Skill') {
      const names = live.inFlight[e.agentId ? 'agent' : 'main']
      const skill = skillName(e)
      names.push(skill)
      try {
        return await next(e)
      } finally {
        names.splice(names.indexOf(skill), 1)
      }
    }
    const result = await next(e)
    if (e.agentId || 'deny' in result || result.isError) return result
    if (live.run) {
      const { tool, tool_use_id, consent, agentId, ...input } = e as unknown as Record<string, unknown>
      const text = JSON.stringify(input)
      markSeen(live.run, String(tool), text)
      if (live.run.steps.some(step => step.orFile)) live.run.inputs.push(text)
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const run = live.run
    // A subagent's turn ends inside main's: the skill's run goes on.
    if (!run || e.isAborted || e.agentId !== undefined) return result
    await settleByFile($, run)
    await settleByTree($, run)
    if (missingSteps(run).length === 0 || run.isFollowedUp) {
      live.run = undefined
      return result
    }
    run.isFollowedUp = true
    void $.prompt.submit({ text: followUpText(run) }).catch(() => undefined)
    return result
  })
}
