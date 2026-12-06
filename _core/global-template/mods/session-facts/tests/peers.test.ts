import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// The tasks mod's compaction line as the ctx row reads it: only while that mod runs in this session and
// would compact at a turn's end. At half full against the window, the tick sits before the line's cell,
// so the empty run before it names the line: three cells for 85%, four for 90%, two for 70%.

const NOW = Date.UTC(2026, 9, 2, 16, 0, 0)
const HOME = 'C:/Users/me'
const TASKS = `${HOME}/.claude/mods-data/tasks`
const ALIVE = { [`${TASKS}/sess-a.alive`]: '1', [`${HOME}/.claude.json`]: '{}' }
const PROPS = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never

function world(on: On, files: Record<string, string>, loaded: Record<string, unknown>) {
  mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: HOME })
  on('session.id', () => ({ value: 'sess-a' }))
  const zone = { exitCode: 0, stdout: '420 America/Phoenix\n', stderr: '' }
  on('process.run', () => ({ value: { ...zone, isStdoutTruncated: false, isStderrTruncated: false } }))
  const context = { tokens: 250_000, window: 500_000 }
  on('session.usage', () => ({ value: { startedAt: 0, context, rateLimits: [] } }))
  on('settings.read', () => ({ value: { pluginConfigs: { tasks: { options: loaded } } } }) as never)
  on('fs.read', ($, e) => {
    const text = files[e.path.replaceAll('\\', '/')]
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  on('ui.render', () => ({ type: 'Box', children: [] }) as never)
}

const settings = (values: object) => ({ ...ALIVE, [`${TASKS}/settings.json`]: JSON.stringify(values) })
const CASES: [string, Record<string, string>, Record<string, unknown>, string | undefined][] = [
  ['the tasks mod not running here', { [`${HOME}/.claude.json`]: '{}' }, {}, undefined],
  ['its default', ALIVE, {}, '▱▱▱'],
  ['a saved line', settings({ compactAtPercent: 90 }), {}, '▱▱▱▱'],
  ['a line it loaded with', ALIVE, { compactAtPercent: 70 }, '▱▱'],
  ['the saved line over the loaded one', settings({ compactAtPercent: 90 }), { compactAtPercent: 70 }, '▱▱▱▱'],
  ['its line off', settings({ compactAtPercent: 0 }), {}, undefined],
  ['its keep-going off', settings({ keepGoing: false }), {}, undefined],
  ['auto-compaction off', { ...ALIVE, [`${HOME}/.claude.json`]: '{"autoCompactEnabled":false}' }, {}, undefined],
]
for (const [name, files, loaded, emptyBeforeTick] of CASES)
  test(`the row's compaction line with ${name}`, async ($, on) => {
    world(on, files, loaded)
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    const row = { plugin: 'session-facts', surface: 'terminal', component: 'AbovePrompt', props: PROPS } as const
    const ui = await $.ui.mount(row)
    const tick = await ui.find({ type: 'Text', text: '┊' } as never)
    expect(tick !== undefined).toBe(emptyBeforeTick !== undefined)
    if (emptyBeforeTick) expect(await ui.find({ type: 'Text', text: emptyBeforeTick } as never)).toBeDefined()
  })
