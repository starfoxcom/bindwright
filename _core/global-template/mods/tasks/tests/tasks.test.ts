import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'
import type { Mirror } from '../hooks/mirror'
import { HELP } from '../hooks/help'
import { MKDIR_SCRIPT, SWEEP_SCRIPT } from '../hooks/register'

const MIRROR_FILE = 'C:/Users/me/.claude/mods-data/tasks/sess-a.json'

type World = {
  files: Map<string, string>
  nextId: number
  listed: { id: string; subject: string; status: string }[]
  runs: string[][]
  /** Writes to the mods-data folder fail (a folder that cannot be written). */
  isDataDown?: boolean
  /** Files past the sweep's age limit. */
  old: string[]
  commands: { name: string; argumentHint?: string }[]
  opened: string[]
  /** The engine refuses the command name, as it does a built-in's. */
  isCommandRefused?: boolean
  clock?: ReturnType<typeof mock.clock>
  /** The session id of the moment; a /clear changes it. */
  session: string
}

function world(on: On): World {
  const seen: World = {
    files: new Map(),
    nextId: 1,
    listed: [],
    runs: [],
    old: [],
    commands: [],
    opened: [],
    session: 'sess-a',
  }
  seen.clock = mock.clock(on, { now: Date.UTC(2026, 9, 2, 19, 0, 0) })
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  const key = (path: string) => path.replaceAll('\\', '/')
  on('fs.read', ($, e) => {
    // The mod's manifest, wherever the plugin root is, under the key `plugin.json`.
    const isManifest = key(e.path).endsWith('/plugin.json')
    const text = seen.files.get(key(e.path)) ?? (isManifest ? seen.files.get('plugin.json') : undefined)
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', ($, e) => {
    if (seen.isDataDown && key(e.path).includes('/mods-data/')) throw new Error('EPERM')
    seen.files.set(key(e.path), e.text)
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    const argv = [...(e as never as { argv: string[] }).argv]
    seen.runs.push(argv)
    // The sweep removes the files marked old, all but this session's (test-helper/sweep.spec.cjs runs the
    // real script on real files).
    if (argv[1]?.endsWith(`/${SWEEP_SCRIPT}`)) {
      for (const path of seen.old) if (path !== `${argv[2]}/${argv[3]}.json`) seen.files.delete(path)
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.id', () => ({ value: seen.session }))
  on('session.root', () => ({ value: 'C:/Repos/x' }))
  on('fs.list', ($, e) => {
    const dir = e.path?.replaceAll('\\', '/') ?? ''
    const names = [...seen.files.keys()].filter(key => key.startsWith(`${dir}/`)).map(key => key.slice(dir.length + 1))
    return { value: names.map(name => ({ name, kind: 'file', size: 1, mtimeMs: 1, isLink: false })) } as never
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => {
    if (seen.isCommandRefused) throw new Error(`"/${e.name}" refused: it is a built-in command`)
    seen.commands.push({ name: e.name, argumentHint: e.argumentHint })
    return { value: { command: e.name } as never }
  })
  on('ui.open', ($, e) => {
    seen.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }) as never)
  on('tool.call', { tool: 'TaskCreate' }, ($, e) => {
    const id = String(seen.nextId++)
    return { result: { task: { id, subject: (e as never as { subject: string }).subject } } } as never
  })
  on('tool.call', { tool: 'TaskUpdate' }, ($, e) => {
    const args = e as never as { taskId: string }
    return { result: { success: true, taskId: args.taskId, updatedFields: ['status'] } } as never
  })
  on('tool.call', { tool: 'TaskList' }, () => ({ result: { tasks: seen.listed } }) as never)
  on('tool.call', { tool: 'Read' }, () => ({ result: {}, isReadOnly: true }) as never)
  return seen
}

function mirror(seen: World): Mirror {
  return JSON.parse(seen.files.get(MIRROR_FILE) ?? '{"tasks":[]}') as Mirror
}

async function turn($: Engine): Promise<void> {
  await $.turn.start({ turnId: 't' } as never)
}

async function create($: Engine, subject: string): Promise<void> {
  await $.tool.call({ tool: 'TaskCreate', subject, description: subject } as never)
}

async function update($: Engine, taskId: string, status: string): Promise<{ context?: string[] }> {
  return (await $.tool.call({ tool: 'TaskUpdate', taskId, status } as never)) as never
}

test("a session resumed after the sweep's age limit keeps its own list", async ($, on) => {
  const seen = world(on)
  const old: Mirror = {
    session: 'sess-a',
    updatedAt: 1,
    turn: 4,
    tasks: [{ id: '1', subject: 'Port the mods', status: 'in_progress' }],
  } as never
  seen.files.set(MIRROR_FILE, JSON.stringify(old))
  seen.files.set('C:/Users/me/.claude/mods-data/tasks/sess-old.json', JSON.stringify({ ...old, session: 'sess-old' }))
  seen.old = [MIRROR_FILE, 'C:/Users/me/.claude/mods-data/tasks/sess-old.json']
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })

  expect(seen.files.has('C:/Users/me/.claude/mods-data/tasks/sess-old.json')).toBe(false)
  expect(mirror(seen).tasks.map(t => t.subject)).toEqual(['Port the mods'])
  await turn($)
  await create($, 'Next step')
  expect(mirror(seen).tasks.map(t => t.subject)).toEqual(['Port the mods', 'Next step'])
})

test('the mirror keeps every task, finished ones too', async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  await turn($)
  await create($, 'one')
  await create($, 'two')
  await update($, '1', 'in_progress')
  await update($, '1', 'completed')
  const tasks = mirror(seen).tasks
  expect(tasks.map(task => [task.id, task.status])).toEqual([
    ['1', 'completed'],
    ['2', 'pending'],
  ])
  // The engine's fs makes no folders: the mirror's folder is made through node, once per load.
  const made = seen.runs.filter(argv => argv[2] === MKDIR_SCRIPT)
  expect(made).toEqual([['node', '-e', MKDIR_SCRIPT, 'C:/Users/me/.claude/mods-data/tasks']])
})

test('a second task in progress gets a one-at-a-time note', async ($, on) => {
  world(on)
  await turn($)
  await create($, 'one')
  await create($, 'two')
  await update($, '1', 'in_progress')
  await update($, '2', 'in_progress')
  const next = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as never as { context?: string[] }
  expect((next.context ?? []).join(' ')).toContain('#1 "one" and #2 "two" are all in progress')
})

test('finishing one task and starting the next in one batch is not an overlap', async ($, on) => {
  world(on)
  await turn($)
  await create($, 'one')
  await create($, 'two')
  await update($, '1', 'in_progress')
  await update($, '2', 'in_progress')
  await update($, '1', 'completed')
  const next = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as never as { context?: string[] }
  expect(next.context ?? []).toEqual([])
})

test('a task on hold keeps its reason and is not counted as in progress', async ($, on) => {
  const seen = world(on)
  await turn($)
  await create($, 'one')
  await create($, 'two')
  await update($, '1', 'in_progress')
  await $.tool.call({
    tool: 'TaskUpdate',
    taskId: '2',
    status: 'pending',
    metadata: { hold: 'owner picks the effort' },
  } as never)
  expect(mirror(seen).tasks.find(task => task.id === '2')?.hold).toBe('owner picks the effort')
  await update($, '2', 'in_progress')
  expect(mirror(seen).tasks.find(task => task.id === '2')?.hold).toBe(undefined)
})

test("the mod answers the task tools itself, in the engine tools' shapes", async ($, on) => {
  const seen = world(on)
  on('tool.call', { tool: 'TaskGet' }, () => ({ result: { task: null } }) as never)
  await turn($)
  const made = (await $.tool.call({ tool: 'TaskCreate', subject: 'one', description: 'first' } as never)) as never as {
    result: unknown
  }
  expect(made.result).toEqual({ task: { id: '1', subject: 'one' } })
  await create($, 'two')
  // The engine's fakes never run: ids come from the mod.
  expect(seen.nextId).toBe(1)
  const linked = (await $.tool.call({
    tool: 'TaskUpdate',
    taskId: '2',
    addBlockedBy: ['1'],
    status: 'in_progress',
  } as never)) as never as { result: unknown }
  expect(linked.result).toEqual({
    success: true,
    taskId: '2',
    updatedFields: ['blockedBy', 'status'],
    statusChange: { from: 'pending', to: 'in_progress' },
  })
  const got = (await $.tool.call({ tool: 'TaskGet', taskId: '1' } as never)) as never as { result: unknown }
  expect(got.result).toEqual({
    task: { id: '1', subject: 'one', description: 'first', status: 'pending', blocks: ['2'], blockedBy: [] },
  })
  await update($, '1', 'completed')
  const listed = (await $.tool.call({ tool: 'TaskList' } as never)) as never as { result: unknown }
  expect(listed.result).toEqual({
    tasks: [
      { id: '1', subject: 'one', status: 'completed', owner: undefined, blockedBy: [] },
      { id: '2', subject: 'two', status: 'in_progress', owner: undefined, blockedBy: [] },
    ],
  })
  const missing = (await $.tool.call({ tool: 'TaskUpdate', taskId: '9', status: 'completed' } as never)) as never as {
    result: unknown
  }
  expect(missing.result).toEqual({ success: false, taskId: '9', updatedFields: [], error: 'Task not found' })
  // A status the engine's tool does not know is refused, and the task stays as it was.
  const unknown = (await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'done' } as never)) as never as {
    result: unknown
  }
  expect(unknown.result).toEqual({
    success: false,
    taskId: '2',
    updatedFields: [],
    error: 'status must be pending, in_progress, completed or deleted',
  })
  const still = (await $.tool.call({ tool: 'TaskGet', taskId: '2' } as never)) as never as {
    result: { task: { status: string } }
  }
  expect(still.result.task.status).toBe('in_progress')
})

test('ids never repeat, even after a deleted task', async ($, on) => {
  const seen = world(on)
  await turn($)
  await create($, 'one')
  await create($, 'two')
  await update($, '1', 'completed')
  await update($, '1', 'deleted')
  await update($, '2', 'completed')
  await update($, '2', 'deleted')
  await create($, 'three')
  expect(mirror(seen).tasks.map(task => task.id)).toEqual(['3'])
})

test('a task left in progress is named on the next prompt', async ($, on) => {
  world(on)
  await turn($)
  await create($, 'one')
  await update($, '1', 'in_progress')
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'done' } as never)
  const answer = (await $.prompt.submit({ text: 'next' } as never)) as never as { context?: string[] }
  expect((answer.context ?? []).join(' ')).toContain('Still in progress from an earlier turn: #1 "one"')
})

test('the generic task reminder names the open tasks, or goes away', async ($, on) => {
  world(on)
  on('prompt.attachment', ($, e) => ({ text: e.text }))
  await turn($)
  const empty = await $.prompt.attachment({
    type: 'task_reminder',
    text: 'generic',
    origin: { kind: 'engine' },
  } as never)
  expect(empty.text).toBe(null)
  await create($, 'one')
  await update($, '1', 'in_progress')
  const named = await $.prompt.attachment({
    type: 'task_reminder',
    text: 'generic',
    origin: { kind: 'engine' },
  } as never)
  expect(named.text).toContain('in progress #1 "one"')
})

test('a long turn with no task list is asked for one, once', async ($, on) => {
  world(on)
  await turn($)
  const notes: string[] = []
  for (let i = 0; i < 5; i++) {
    const result = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as never as { context?: string[] }
    notes.push(...(result.context ?? []))
  }
  expect(notes.length).toBe(1)
  expect(notes[0]).toContain('ran 3 tool calls with no task list')
})

// Since Claude Code 2.1.299 a subagent's turn fires turn.start too; it is not a new main turn.
test("a subagent's turn mid-turn does not restart main's count", async ($, on) => {
  world(on)
  await turn($)
  const notes: string[] = []
  for (let i = 0; i < 3; i++) {
    if (i === 2) await $.turn.start({ turnId: 's', agentId: 'a1' } as never)
    const result = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as never as { context?: string[] }
    notes.push(...(result.context ?? []))
  }
  expect(notes.length).toBe(1)
  expect(notes[0]).toContain('ran 3 tool calls with no task list')
})

test("a subagent's turn ending mid-turn leaves main's turn running", async ($, on) => {
  world(on)
  await turn($)
  await create($, 'one')
  await update($, '1', 'in_progress')
  await $.turn.start({ turnId: 's1', agentId: 'a1' } as never)
  await $.turn.complete({
    turnId: 's1',
    agentId: 'a1',
    answer: '',
    durationMs: 1,
    isAborted: false,
    reason: 'answer',
  } as never)
  // A prompt queued while main's turn still runs gets no notes.
  const answer = (await $.prompt.submit({ text: 'next' } as never)) as never as { context?: string[] }
  expect((answer.context ?? []).join(' ')).not.toContain('Still in progress')
})

test('the nudge count saved in the settings file applies from the session start', async ($, on) => {
  const seen = world(on)
  seen.files.set('plugin.json', JSON.stringify({ userConfig: { nudgeAfterTools: { type: 'number' } } }))
  seen.files.set('C:/Users/me/.claude/mods-data/tasks/settings.json', '{"nudgeAfterTools":5}')
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  await turn($)
  const notes: string[] = []
  for (let i = 0; i < 6; i++) {
    const result = (await $.tool.call({ tool: 'Read', file_path: 'a' } as never)) as never as { context?: string[] }
    notes.push(...(result.context ?? []))
  }
  expect(notes.length).toBe(1)
  expect(notes[0]).toContain('ran 5 tool calls with no task list')
})

test('a task deleted unfinished stays in the list as dropped', async ($, on) => {
  const seen = world(on)
  await turn($)
  await create($, 'one')
  await create($, 'two')
  await update($, '1', 'completed')
  await update($, '2', 'deleted')
  await update($, '1', 'deleted')
  const tasks = mirror(seen).tasks
  expect(tasks.map(task => task.id)).toEqual(['2'])
  expect(typeof tasks[0]?.droppedAt).toBe('number')
})

test("a new session sees the previous session's unfinished tasks once", async ($, on) => {
  const seen = world(on)
  seen.files.set(
    'C:/Users/me/.claude/mods-data/tasks/old.json',
    JSON.stringify({
      session: 'old',
      root: 'c:/repos/x',
      updatedAt: 5,
      turn: 9,
      tasks: [
        { id: '7', subject: 'keep going', status: 'in_progress', createdTurn: 1 },
        { id: '8', subject: 'wait', status: 'pending', createdTurn: 1, hold: 'a decision' },
        { id: '9', subject: 'finished', status: 'completed', createdTurn: 1 },
      ],
    }),
  )
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(mirror(seen).carried?.map(task => task.id)).toEqual(['7', '8'])
  const first = (await $.prompt.submit({ text: 'hi' } as never)) as never as { context?: string[] }
  expect((first.context ?? []).join(' ')).toContain('left unfinished: #7 "keep going"; #8 "wait" (on hold: a decision)')
  const second = (await $.prompt.submit({ text: 'again' } as never)) as never as { context?: string[] }
  expect((second.context ?? []).join(' ')).not.toContain('left unfinished')
})

test("the engine's leftover task files are imported, then deleted", async ($, on) => {
  const seen = world(on)
  const engine = 'C:/Users/me/.claude/tasks/sess-a'
  seen.files.set(
    `${engine}/4.json`,
    JSON.stringify({
      id: '4',
      subject: 'old work',
      description: 'd',
      status: 'in_progress',
      blocks: [],
      blockedBy: [],
      metadata: { hold: 'a reply' },
    }),
  )
  seen.files.set(`${engine}/.highwatermark`, '4')
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  const task = mirror(seen).tasks.find(item => item.id === '4')
  expect([task?.subject, task?.status, task?.hold, task?.description]).toEqual([
    'old work',
    'in_progress',
    'a reply',
    'd',
  ])
  expect(mirror(seen).nextId).toBe(5)
  const unlink = seen.runs.find(run => run.includes(engine))
  expect(unlink?.slice(-2)).toEqual([engine, '4.json'])
  await create($, 'next')
  expect(mirror(seen).tasks.map(item => item.id)).toEqual(['4', '5'])
})

test("the engine's task files stay when the mirror holding their copy cannot be written", async ($, on) => {
  const seen = world(on)
  seen.isDataDown = true
  const engine = 'C:/Users/me/.claude/tasks/sess-a'
  const task = { id: '4', subject: 'old work', description: 'd', status: 'pending', blocks: [], blockedBy: [] }
  seen.files.set(`${engine}/4.json`, JSON.stringify(task))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(seen.runs.find(run => run.includes(engine))).toBeUndefined()
})

test("after a reload the engine's store is left alone, even a subagent task matching a mirror task", async ($, on) => {
  const seen = world(on)
  const engine = 'C:/Users/me/.claude/tasks/sess-a'
  seen.files.set(
    MIRROR_FILE,
    JSON.stringify({
      session: 'sess-a',
      updatedAt: 1,
      turn: 1,
      tasks: [{ id: '1', subject: 'run the tests', status: 'pending', createdTurn: 1 }],
    }),
  )
  // A live subagent's first task: the engine numbers it 1, and the step was delegated word for word.
  seen.files.set(`${engine}/1.json`, JSON.stringify({ id: '1', subject: 'run the tests', status: 'in_progress' }))
  seen.files.set(`${engine}/2.json`, JSON.stringify({ id: '2', subject: 'a subagent step', status: 'pending' }))
  // A hot reload: no session.start before the next turn.
  await turn($)
  expect(seen.runs.find(run => run.includes(engine))).toBeUndefined()
  expect(mirror(seen).tasks.map(task => [task.id, task.status])).toEqual([['1', 'pending']])
})

test('/task-list opens the list or its settings, and help or anything else lists its verbs', async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  expect(seen.commands).toEqual([{ name: 'task-list', argumentHint: '[help | settings | set | phone]' }])
  const run = (args: string) => $.command.run({ command: 'task-list', args } as never)
  expect(await run('')).toEqual(expect.objectContaining({ text: 'Opened the task list.' }))
  expect(await run('settings')).toEqual(expect.objectContaining({ text: 'Opened the tasks settings.' }))
  expect(seen.opened).toEqual(['tasks', 'tasks-settings'])
  for (const args of ['help', 'lists']) expect(await run(args)).toEqual(expect.objectContaining({ text: HELP }))
})

const NOW = Date.UTC(2026, 9, 2, 19, 0, 0)
const DIR = 'C:/Users/me/.claude/mods-data/tasks'
const OPEN_TASK = { id: '7', subject: 'keep going', status: 'in_progress', createdTurn: 1 }
const STALE_MS = 3 * 60_000

for (const { name, aliveAt, endedAt, isCarried } of [
  { name: 'a session still running', aliveAt: NOW - 60_000, endedAt: undefined, isCarried: false },
  { name: 'a session stamped at the stale limit', aliveAt: NOW - STALE_MS, endedAt: undefined, isCarried: false },
  { name: 'a session just past the stale limit', aliveAt: NOW - STALE_MS - 1, endedAt: undefined, isCarried: true },
  { name: 'a session that ended after its last stamp', aliveAt: NOW - 60_000, endedAt: NOW - 30_000, isCarried: true },
  { name: 'a session resumed after it ended', aliveAt: NOW - 10_000, endedAt: NOW - 30_000, isCarried: false },
  { name: 'a session from before the stamps', aliveAt: undefined, endedAt: undefined, isCarried: true },
  { name: 'a session with a damaged stamp', aliveAt: 'garbage', endedAt: undefined, isCarried: true },
]) {
  test(`carry-over from ${name}: ${isCarried ? 'carried' : 'left alone'}`, async ($, on) => {
    const seen = world(on)
    const other = { session: 'other', root: 'c:/repos/x', updatedAt: 5, turn: 9, tasks: [OPEN_TASK], endedAt }
    seen.files.set(`${DIR}/other.json`, JSON.stringify(other))
    if (aliveAt !== undefined) seen.files.set(`${DIR}/other.alive`, String(aliveAt))
    await $.session.start({ cwd: 'C:/Repos/x' } as never)
    expect(mirror(seen).carried?.map(task => task.id)).toEqual(isCarried ? ['7'] : undefined)
  })
}

test('a running session stamps at start, each turn and each minute; its end marks the list', async ($, on) => {
  const seen = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(seen.files.get(`${DIR}/sess-a.alive`)).toBe(String(NOW))
  await seen.clock?.advance(60_000)
  expect(seen.files.get(`${DIR}/sess-a.alive`)).toBe(String(NOW + 60_000))
  await turn($)
  await create($, 'work')
  await $.session.end({ reason: 'other', sessionId: 'sess-a' } as never)
  expect(mirror(seen).endedAt).toBe(NOW + 60_000)
})

test("the minute stamp never rewrites the task list, even an ended session's", async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  const ended = { session: 'sess-a', root: 'c:/repos/x', updatedAt: 5, turn: 2, tasks: [OPEN_TASK], endedAt: NOW }
  seen.files.set(MIRROR_FILE, JSON.stringify(ended))
  await seen.clock?.advance(60_000)
  expect(JSON.parse(seen.files.get(MIRROR_FILE) ?? '{}')).toEqual(ended)
})

test('a hot reload never repeats the carried-over note', async ($, on) => {
  const seen = world(on)
  // This session's own mirror, as a reloaded module finds it (no session.start): the note already went out.
  const own = { session: 'sess-a', root: 'c:/repos/x', updatedAt: 5, turn: 2, tasks: [] }
  seen.files.set(MIRROR_FILE, JSON.stringify({ ...own, carried: [OPEN_TASK], isCarryNoted: true }))
  const answer = (await $.prompt.submit({ text: 'hi' } as never)) as never as { context?: string[] }
  expect((answer.context ?? []).join(' ')).not.toContain('left unfinished')
})

test('a refused command name never stops the rest of the session start', async ($, on) => {
  const seen = world(on)
  seen.isCommandRefused = true
  const old = { session: 'old', root: 'c:/repos/x', updatedAt: 5, turn: 9 }
  const task = { id: '7', subject: 'go', status: 'pending', createdTurn: 1 }
  seen.files.set('C:/Users/me/.claude/mods-data/tasks/old.json', JSON.stringify({ ...old, tasks: [task] }))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(mirror(seen).carried?.map(task => task.id)).toEqual(['7'])
})

test("after a /clear, the new session carries the old one's leftovers at its first prompt", async ($, on) => {
  const seen = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  await turn($)
  await create($, 'left open')
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'done' } as never)
  await $.session.end({ reason: 'clear', sessionId: 'sess-a' } as never)
  // The same process goes on under a new id, with no session.start.
  seen.session = 'sess-b'
  const answer = (await $.prompt.submit({ text: 'hi' } as never)) as never as { context?: string[] }
  const carried = JSON.parse(seen.files.get(`${DIR}/sess-b.json`) ?? '{}').carried ?? []
  expect(carried.map((task: { subject: string }) => task.subject)).toEqual(['left open'])
  expect((answer.context ?? []).join(' ')).toContain('left open')
})

test("a finished session's leftovers are carried over once, never into every later session", async ($, on) => {
  const seen = world(on)
  const old = { session: 'old', root: 'c:/repos/x', updatedAt: 5, turn: 9, tasks: [OPEN_TASK] }
  seen.files.set(`${DIR}/old.json`, JSON.stringify(old))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(mirror(seen).carried?.map(task => task.id)).toEqual(['7'])
  // Marked only once the note reached the model: a session ending before its first prompt saw nothing.
  expect(JSON.parse(seen.files.get(`${DIR}/old.json`) ?? '{}').handedOverAt).toBeUndefined()
  await $.prompt.submit({ text: 'hi' } as never)
  expect(JSON.parse(seen.files.get(`${DIR}/old.json`) ?? '{}').handedOverAt).toBe(NOW)
})

test('a list resumed and saved again after it was carried is not marked', async ($, on) => {
  const seen = world(on)
  const old = { session: 'old', root: 'c:/repos/x', updatedAt: 5, turn: 9, tasks: [OPEN_TASK] }
  seen.files.set(`${DIR}/old.json`, JSON.stringify(old))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  const newer = { ...OPEN_TASK, id: '9', subject: 'added after the carry' }
  seen.files.set(`${DIR}/old.json`, JSON.stringify({ ...old, updatedAt: 50, tasks: [OPEN_TASK, newer] }))
  await $.prompt.submit({ text: 'hi' } as never)
  expect(JSON.parse(seen.files.get(`${DIR}/old.json`) ?? '{}').handedOverAt).toBeUndefined()
})

test('a list already handed over is not carried again', async ($, on) => {
  const seen = world(on)
  const old = { session: 'old', root: 'c:/repos/x', updatedAt: 5, turn: 9, tasks: [OPEN_TASK], handedOverAt: 1 }
  seen.files.set(`${DIR}/old.json`, JSON.stringify(old))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(mirror(seen).carried).toBeUndefined()
})

test('a handed-over session that is resumed and saves its list is current again', async ($, on) => {
  const seen = world(on)
  const own = { session: 'sess-a', root: 'c:/repos/x', updatedAt: 5, turn: 2, tasks: [OPEN_TASK], handedOverAt: 1 }
  seen.files.set(MIRROR_FILE, JSON.stringify(own))
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  await turn($)
  await create($, 'more work')
  expect(mirror(seen).handedOverAt).toBeUndefined()
})

test('a bare /task-list typed over Remote Control answers with the phone text', async ($, on) => {
  world(on)
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  const bridge = { command: 'task-list', args: '', origin: { kind: 'bridge' } }
  const answer = (await $.command.run(bridge as never)) as { text: string }
  expect(answer.text.split('\n')).toEqual(['📋 No task list in this session.', '/task-list help for more'])
})

// Where the session offers no TaskCreate, the mod brings its own four list tools and answers them from the
// same list; where it does, it adds none, so the model never sees two sets.
test('the own list tools stand in only where the built-in task tools are missing', async ($, on) => {
  const seen = world(on)
  const registered: string[] = []
  // The tools registered as changing nothing and safe to run beside other reads, as the built-ins they stand for.
  const readers: string[] = []
  let offered = ['Read', 'Bash']
  on('tool.list', () => ({ value: offered.map(name => ({ name })) }) as never)
  on('session.version', () => ({ value: { version: '2.1.334', base: '2.1.334', builtAt: '' } }) as never)
  on('tool.register', ($, e) => {
    registered.push(e.name)
    if (e.isReadOnly && e.isConcurrencySafe) readers.push(e.name)
    return { value: { tool: `mcp__tasks__${e.name}` } }
  })
  // A user's own MCP server named `tasks`: its tools are never the mod's to answer.
  on('tool.call', { tool: /^mcp__tasks__create$/ }, () => ({ result: 'from the server' }) as never)
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(registered).toEqual(['taskmod_create', 'taskmod_update', 'taskmod_list', 'taskmod_get'])
  expect(readers).toEqual(['taskmod_list', 'taskmod_get'])
  await turn($)
  const made = (await $.tool.call({ tool: 'mcp__tasks__taskmod_create', subject: 'one', description: 'first' } as
    never)) as never as { result: unknown }
  // A stand-in has no built-in result mapper, so the model reads the record as text.
  expect(typeof made.result).toBe('string')
  expect(JSON.parse(made.result as string)).toEqual({ task: { id: '1', subject: 'one' } })
  await $.tool.call({ tool: 'mcp__tasks__taskmod_update', taskId: '1', status: 'in_progress' } as never)
  expect(mirror(seen).tasks.map(t => [t.subject, t.status])).toEqual([['one', 'in_progress']])
  const listed = (await $.tool.call({ tool: 'mcp__tasks__taskmod_list' } as never)) as never as { result: unknown }
  expect(listed.result as string).toContain('"subject":"one"')
  const fromSubagent = (await $.tool.call({ tool: 'mcp__tasks__taskmod_create', subject: 'x', description: 'x',
    agentId: 'a1' } as never)) as never as { deny?: string }
  expect(fromSubagent.deny).toContain('main session')
  for (const agentId of [undefined, 'a1']) {
    const passed = (await $.tool.call({ tool: 'mcp__tasks__create', subject: 'y', description: 'y',
      agentId } as never)) as never as { result?: unknown }
    expect(passed).toEqual({ result: 'from the server' })
  }
  expect(mirror(seen).tasks).toHaveLength(1)

  // The built-in tools offered, or the stand-ins' names already taken: nothing more is registered.
  for (const tools of [['Read', 'TaskCreate', 'TaskUpdate'], ['Read', 'mcp__tasks__taskmod_create']]) {
    registered.length = 0
    offered = tools
    await $.session.start({ cwd: 'C:/Repos/x' } as never)
    expect(registered).toEqual([])
  }
})

// A Claude Code before 2.1.334 knows no tool traits, so the stand-ins register without them and the set stays whole.
test('the own list tools register without traits before Claude Code 2.1.334', async ($, on) => {
  world(on)
  const registered: string[] = []
  on('tool.list', () => ({ value: [{ name: 'Read' }] }) as never)
  on('session.version', () => ({ value: { version: '2.1.333', base: '2.1.333', builtAt: '' } }) as never)
  on('tool.register', ($, e) => {
    registered.push(`${e.name}${e.isReadOnly || e.isConcurrencySafe ? ' with traits' : ''}`)
    return { value: { tool: `mcp__tasks__${e.name}` } }
  })
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  expect(registered).toEqual(['taskmod_create', 'taskmod_update', 'taskmod_list', 'taskmod_get'])
})

async function endTurn($: Engine): Promise<void> {
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'done' } as never)
}

// The context a prompt from the given origin is sent with, joined.
async function contextOf($: Engine, origin: string): Promise<string> {
  const answer = (await $.prompt.submit({ text: 'hi', origin: { kind: origin } } as never)) as never as {
    context?: string[]
  }
  return (answer.context ?? []).join(' ')
}

const ANNOUNCE_HITS: [string, unknown][] = [
  ['the id', '1'],
  ['the id as a number', 1],
  ['the id as the note prints it', '#1'],
]

for (const [name, announce] of ANNOUNCE_HITS) {
  test(`an announce naming an open task by ${name} returns it and changes nothing`, async ($, on) => {
    const seen = world(on)
    await $.session.start({ cwd: 'C:/Repos/x' } as never)
    await turn($)
    await create($, 'Port the mods')
    const before = JSON.stringify(mirror(seen))
    const made = (await $.tool.call({
      tool: 'TaskCreate',
      subject: 'Port the mods',
      description: 'Port the mods',
      metadata: { announce },
    } as never)) as never as { result: unknown }
    expect(made.result).toEqual({ task: { id: '1', subject: 'Port the mods' } })
    expect(JSON.stringify(mirror(seen))).toBe(before)
  })
}

const ANNOUNCE_MISSES: [string, string, boolean][] = [
  ['an id no task has', '9', false],
  ['a task already completed', '1', true],
]

for (const [name, announce, isDone] of ANNOUNCE_MISSES) {
  test(`an announce of ${name} is refused and creates nothing`, async ($, on) => {
    const seen = world(on)
    await $.session.start({ cwd: 'C:/Repos/x' } as never)
    await turn($)
    await create($, 'Port the mods')
    if (isDone) await update($, '1', 'completed')
    const before = JSON.stringify(mirror(seen))
    const made = (await $.tool.call({
      tool: 'TaskCreate',
      subject: 'Next step',
      description: 'Next step',
      metadata: { announce },
    } as never)) as never as { deny?: string }
    expect(made.deny).toContain('no task was created')
    expect(JSON.stringify(mirror(seen))).toBe(before)
  })
}

test('an announced status keeps the hold of a task in progress and changes nothing', async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  await turn($)
  await create($, 'Port the mods')
  await update($, '1', 'in_progress')
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', metadata: { hold: 'a reply' } } as never)
  const before = JSON.stringify(mirror(seen))
  const sent = (await $.tool.call({
    tool: 'TaskUpdate',
    taskId: '1',
    status: 'in_progress',
    metadata: { announce: '1' },
  } as never)) as never as { result: { statusChange?: unknown } }
  expect(sent.result.statusChange).toEqual({ from: 'pending', to: 'in_progress' })
  expect(JSON.stringify(mirror(seen))).toBe(before)
})

// The session offers the built-in TaskCreate, whose calls the Claude app's task panel reads.
function offerTaskCreate(on: On): void {
  on('tool.list', () => ({ value: [{ name: 'TaskCreate' }] }) as never)
}

test('the first bridge prompt between turns re-announces the open tasks once', async ($, on) => {
  const seen = world(on)
  offerTaskCreate(on)
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  await turn($)
  await create($, 'Port the mods')
  await endTurn($)
  expect(await contextOf($, 'bridge')).toContain('[tasks] Remote Control is connected:')
  expect(mirror(seen).isAnnounced).toBe(true)
  expect(await contextOf($, 'bridge')).not.toContain('Remote Control is connected')
})

const RELOADED_ANNOUNCES: [string, boolean][] = [
  ['already announced keeps it from repeating', true],
  ['not announced yet still gets it', false],
]

for (const [name, isAnnounced] of RELOADED_ANNOUNCES) {
  test(`after a hot reload, a list ${name}`, async ($, on) => {
    const seen = world(on)
    offerTaskCreate(on)
    // This session's own list, as a reloaded module finds it (no session.start).
    const own = { session: 'sess-a', root: 'c:/repos/x', updatedAt: 5, turn: 2, tasks: [OPEN_TASK] }
    seen.files.set(MIRROR_FILE, JSON.stringify({ ...own, isAnnounced }))
    const context = await contextOf($, 'bridge')
    expect(context.includes('Remote Control is connected')).toBe(!isAnnounced)
  })
}

const ANNOUNCE_REFUSALS: [string, string, string | undefined, string][] = [
  ['another status than the task has', 'in_progress', 'completed', 'cannot set it to completed'],
  ['a task already completed', 'completed', 'in_progress', 'cannot set it to in_progress'],
  ['a task already completed, with no status', 'completed', undefined, 'there is nothing to announce'],
]

for (const [name, status, sent, error] of ANNOUNCE_REFUSALS) {
  test(`an announced status naming ${name} is refused and changes nothing`, async ($, on) => {
    const seen = world(on)
    await $.session.start({ cwd: 'C:/Repos/x' } as never)
    await turn($)
    await create($, 'Port the mods')
    await update($, '1', status)
    const before = JSON.stringify(mirror(seen))
    const call = { tool: 'TaskUpdate', taskId: '1', status: sent, metadata: { announce: '1' } }
    const answer = (await $.tool.call(call as never)) as never as { result: { success: boolean; error: string } }
    expect(answer.result.success).toBe(false)
    expect(answer.result.error).toContain(error)
    expect(JSON.stringify(mirror(seen))).toBe(before)
  })
}

test('the announce note lists each open task with its status or hold', async ($, on) => {
  world(on)
  offerTaskCreate(on)
  await $.session.start({ cwd: 'C:/Repos/x' } as never)
  await turn($)
  await create($, 'Port the mods')
  await create($, 'Write the tests')
  await create($, 'Check the phone')
  await update($, '2', 'in_progress')
  await update($, '3', 'in_progress')
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', metadata: { hold: 'the user' } } as never)
  await endTurn($)
  expect(await contextOf($, 'bridge')).toContain(
    '#1 "Port the mods" (pending); #2 "Write the tests" (in_progress); #3 "Check the phone" (on hold)',
  )
})

const NO_ANNOUNCE_ROWS: [string, string, boolean, boolean][] = [
  ['a composer prompt with open tasks', 'composer', true, true],
  ['a bridge prompt with no open task', 'bridge', false, true],
  ['a bridge prompt in a session without the built-in TaskCreate', 'bridge', true, false],
]

for (const [name, origin, hasOpenTask, isCreateOffered] of NO_ANNOUNCE_ROWS) {
  test(`${name} adds no announce note`, async ($, on) => {
    world(on)
    if (isCreateOffered) offerTaskCreate(on)
    await $.session.start({ cwd: 'C:/Repos/x' } as never)
    await turn($)
    if (hasOpenTask) await create($, 'Port the mods')
    await endTurn($)
    expect(await contextOf($, origin)).not.toContain('Remote Control is connected')
  })
}
