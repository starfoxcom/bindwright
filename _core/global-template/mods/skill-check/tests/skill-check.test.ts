import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { isMainSkill } from '../hooks/register'

const CONTRACTS = {
  'my-game': {
    'close-session': [
      { step: 'the board check', match: 'board_check\\.py', tools: ['Bash', 'PowerShell'] },
      { step: 'a commit', match: 'git commit', orCleanTree: true },
    ],
    'hand-off': [
      { step: 'the new hand-off', match: 'HANDOFF_\\d+\\.md', tools: ['Write'], orFile: '^HANDOFF_\\d+\\.md$' },
    ],
  },
}

/** When every run in these tests starts, in `$.clock.now()`'s milliseconds. */
const STARTED_AT = 1_000_000

/** What `git status --porcelain` answers in the project: an exit code and its output. */
type Status = { exitCode: number; stdout: string }

const ROOT = 'C:/Repos/my-game'
const DIRTY: Status = { exitCode: 0, stdout: ' M src/game.ts\n' }
const CLEAN: Status = { exitCode: 0, stdout: '' }
const STATUS_ARGS = 'status --porcelain --untracked-files=normal --ignore-submodules=none'

type World = {
  prompts: string[]
  duringSkill?: () => Promise<unknown>
  /** The folder the shell's last `cd` left the session in. */
  cwd: string
  /** Each folder's answer; a folder with none is not a repository. */
  status: Record<string, Status>
  /** The files in the project's root folder, each with its modification time. */
  files: { name: string; mtimeMs: number }[]
}

function world(on: On, env: Record<string, string> = {}): World {
  const seen: World = { prompts: [], cwd: ROOT, status: { [ROOT]: DIRTY }, files: [] }
  on('clock.now', () => ({ value: STARTED_AT }))
  on('fs.list', ($, e) => {
    if (e.path.replaceAll('\\', '/') !== ROOT) throw new Error('ENOENT')
    return { value: seen.files.map(file => ({ ...file, kind: 'file', size: 1, isLink: false })) } as never
  })
  on('process.run', ($, e) => {
    const [git, flag, folder, ...rest] = e.argv
    if (git !== 'git' || flag !== '-C' || rest.join(' ') !== STATUS_ARGS) throw new Error(`unexpected: ${e.argv}`)
    const status = seen.status[folder ?? ''] ?? { exitCode: 128, stdout: '' }
    return { value: { ...status, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('session.cwd', () => ({ value: seen.cwd }))
  mock.env(on, { USERPROFILE: 'C:/Users/me', ...env })
  on('fs.read', ($, e) => {
    if (e.path.replaceAll('\\', '/') !== 'C:/Users/me/.claude/skill-contracts.json') throw new Error('ENOENT')
    return { value: JSON.stringify(CONTRACTS) }
  })
  on('session.root', () => ({ value: ROOT }))
  on('skill.prompt', ($, e) => ({ text: e.text }))
  // The Skill tool expands the skill's prompt inside its own call, as the engine does.
  on('tool.call', { tool: 'Skill' }, async () => {
    await seen.duringSkill?.()
    return { result: {} } as never
  })
  on('prompt.submit', ($, e) => {
    seen.prompts.push(e.text)
    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', { tool: 'Bash' }, () => ({ result: {} }) as never)
  return seen
}

async function runSkill($: Engine): Promise<void> {
  await $.skill.prompt({ skill: 'close-session', text: '' })
}

async function shell($: Engine, command: string): Promise<void> {
  await $.tool.call({ tool: 'Bash', command } as never)
}

async function endTurn($: Engine): Promise<void> {
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'done' } as never)
}

test('a run that shows every step ends quietly', async ($, on) => {
  const seen = world(on)
  await runSkill($)
  await shell($, 'python tools/board/board_check.py')
  await shell($, 'git commit -q -F msg.txt')
  await endTurn($)
  expect(seen.prompts).toEqual([])
})

test('a run with a missing step gets one follow-up naming it', async ($, on) => {
  const seen = world(on)
  await runSkill($)
  await shell($, 'git commit -q -F msg.txt')
  await endTurn($)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('no sign of the board check')
  await endTurn($)
  expect(seen.prompts.length).toBe(1)
})

// A close whose work all landed through merged pull requests has nothing to commit.
const WORKTREE = 'C:/Repos/my-game-fix'
const TREES: { name: string; status: Record<string, Status>; cwd?: string; followUp?: string }[] = [
  { name: 'a clean tree settles the commit step', status: { [ROOT]: CLEAN } },
  {
    name: 'uncommitted changes still owe the commit',
    status: { [ROOT]: DIRTY },
    followUp: 'no sign of a commit (the working tree still has uncommitted changes)',
  },
  {
    name: 'an untracked file still owes the commit',
    status: { [ROOT]: { exitCode: 0, stdout: '?? notes.md\n' } },
    followUp: 'still has uncommitted changes',
  },
  {
    name: 'a tree git cannot read still owes the commit',
    status: {},
    followUp: 'no sign of a commit (the working tree could not be read)',
  },
  {
    name: 'changes in the worktree the shell is in still owe the commit, with the root clean',
    status: { [ROOT]: CLEAN, [WORKTREE]: DIRTY },
    cwd: WORKTREE,
    followUp: 'still has uncommitted changes',
  },
  { name: 'a clean root and a clean worktree settle it', status: { [ROOT]: CLEAN, [WORKTREE]: CLEAN }, cwd: WORKTREE },
]

for (const row of TREES) {
  test(`at a run's end, ${row.name}`, async ($, on) => {
    const seen = world(on)
    seen.status = row.status
    seen.cwd = row.cwd ?? ROOT
    await runSkill($)
    await shell($, 'python tools/board/board_check.py')
    await endTurn($)
    if (!row.followUp) return expect(seen.prompts).toEqual([])
    expect(seen.prompts.length).toBe(1)
    expect(seen.prompts[0]).toContain(row.followUp)
  })
}

test('an empty CLAUDE_CONFIG_DIR reads the contracts from ~/.claude', async ($, on) => {
  const seen = world(on, { CLAUDE_CONFIG_DIR: '' })
  await runSkill($)
  await shell($, 'git commit -q -F msg.txt')
  await endTurn($)
  expect(seen.prompts.length).toBe(1)
})

test("a subagent's turn ending mid-run is not the run's end", async ($, on) => {
  const seen = world(on)
  await runSkill($)
  await shell($, 'python tools/board/board_check.py')
  await $.turn.complete({
    turnId: 's',
    agentId: 'a1',
    answer: '',
    durationMs: 1,
    isAborted: false,
    reason: 'done',
  } as never)
  expect(seen.prompts).toEqual([])
  await shell($, 'git commit -q -F msg.txt')
  await endTurn($)
  expect(seen.prompts).toEqual([])
})

test('a skill with no contract is left alone', async ($, on) => {
  const seen = world(on)
  await $.skill.prompt({ skill: 'find', text: '' })
  await endTurn($)
  expect(seen.prompts).toEqual([])
})

test('the Skill tool starts a run like a typed /name', async ($, on) => {
  const seen = world(on)
  seen.duringSkill = () => runSkill($)
  await $.tool.call({ tool: 'Skill', skill: 'close-session' } as never)
  await shell($, 'git commit -q -F msg.txt')
  await endTurn($)
  expect(seen.prompts.length).toBe(1)
  expect(seen.prompts[0]).toContain('no sign of the board check')
})

test("a subagent's skill starts no run for the main session", async ($, on) => {
  const seen = world(on)
  seen.duringSkill = () => runSkill($)
  await $.tool.call({ tool: 'Skill', skill: 'close-session', agentId: 'a1' } as never)
  await endTurn($)
  expect(seen.prompts).toEqual([])
})

test("the main session's skill starts a run even while a subagent's skill is expanding", async ($, on) => {
  const seen = world(on)
  let isInner = false
  seen.duringSkill = async () => {
    if (isInner) return runSkill($)
    isInner = true
    return $.tool.call({ tool: 'Skill', skill: 'close-session' } as never)
  }
  await $.tool.call({ tool: 'Skill', skill: 'other', agentId: 'a1' } as never)
  await endTurn($)
  expect(seen.prompts.length).toBe(1)
})

test("a subagent's skill expanding inside the main session's Skill call starts no run", async ($, on) => {
  const seen = world(on)
  let isInner = false
  seen.duringSkill = async () => {
    if (isInner) return runSkill($)
    isInner = true
    return $.tool.call({ tool: 'Skill', skill: 'close-session', agentId: 'a1' } as never)
  }
  await $.tool.call({ tool: 'Skill', skill: 'other' } as never)
  await endTurn($)
  expect(seen.prompts).toEqual([])
})

test('whose skill: by the skill named in the calls in flight', () => {
  expect(isMainSkill({ main: [], agent: [] }, 'a')).toBe(true)
  expect(isMainSkill({ main: ['a'], agent: ['a'] }, 'a')).toBe(true)
  expect(isMainSkill({ main: ['b'], agent: ['a'] }, 'a')).toBe(false)
  expect(isMainSkill({ main: [], agent: ['b'] }, 'a')).toBe(true)
})

// A hand-off moved from the last one by any command counts once its file changed during the run.
const HAND_OFF_ROWS: { name: string; files: World['files']; isFollowedUp: boolean }[] = [
  {
    name: 'a hand-off modified during the run',
    files: [{ name: 'HANDOFF_2.md', mtimeMs: STARTED_AT + 5 }],
    isFollowedUp: false,
  },
  {
    name: 'only the last hand-off, from before the run',
    files: [{ name: 'HANDOFF_1.md', mtimeMs: STARTED_AT - 5 }],
    isFollowedUp: true,
  },
  {
    name: 'a hand-off a checkout wrote, never named by the run',
    files: [{ name: 'HANDOFF_3.md', mtimeMs: STARTED_AT + 5 }],
    isFollowedUp: true,
  },
  {
    name: 'another file modified during the run',
    files: [{ name: 'notes.md', mtimeMs: STARTED_AT + 5 }],
    isFollowedUp: true,
  },
]

for (const row of HAND_OFF_ROWS) {
  test(`orFile: ${row.name}`, async ($, on) => {
    const seen = world(on)
    seen.files = row.files
    await $.skill.prompt({ skill: 'hand-off', text: '' })
    await shell($, 'git mv HANDOFF_1.md "HANDOFF_2.md"')
    await endTurn($)
    expect(seen.prompts.length).toBe(row.isFollowedUp ? 1 : 0)
  })
}
