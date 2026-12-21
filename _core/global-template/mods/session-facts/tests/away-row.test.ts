import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

// While ~/.bindwright/away.json exists the person sees it too: a row above the prompt, and a line in the phone
// text. Both follow the file on their own, with no prompt in between, also while the usage cannot be read.

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)
const LEFT_AT = JSON.stringify({ since: '2026-12-20T02:15:36-07:00' })
const NOTICE = 'away mode on since Sun 02:15 · /bindwright:back ends it'
const REFRESH_MS = 6_000
const PROPS = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never

function rowWorld(on: On) {
  const world: { away?: string; isUsageDown: boolean; clock: ReturnType<typeof mock.clock> } = {
    isUsageDown: false,
    clock: mock.clock(on, { now: NOW }),
  }
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  const zone = { exitCode: 0, stdout: '420 America/Mazatlan\n', stderr: '' }
  on('process.run', () => ({ value: { ...zone, isStdoutTruncated: false, isStderrTruncated: false } }))
  const context = { tokens: 250_000, window: 500_000 }
  on('session.usage', () => {
    if (world.isUsageDown) throw new Error('usage is down')
    return { value: { startedAt: 0, context, rateLimits: [] } }
  })
  on('fs.read', ($, e) => {
    if (world.away === undefined || !e.path.replaceAll('\\', '/').endsWith('.bindwright/away.json'))
      throw new Error('ENOENT')
    return { value: world.away }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  on('session.attach', ($, e) => ({ clientId: e.clientId }))
  on('ui.render', () => ({ type: 'Box', children: [] }) as never)
  return world
}

async function awayRow($: Engine, surface: 'terminal' | 'desktop') {
  const ui = await $.ui.mount({ plugin: 'session-facts', surface, component: 'AbovePrompt', props: PROPS })
  const found = await ui.find({ type: 'Text', text: `🚶 ${NOTICE}` })
  return found as never as { props: { color?: string } } | undefined
}

async function phoneAnswer($: Engine): Promise<string> {
  const answer = await $.command.run({ command: 'session-facts', args: 'phone' } as never)
  return (answer as { text: string }).text
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the away row comes and goes with the away file`, async ($, on) => {
    const world = rowWorld(on)
    if (surface === 'terminal') {
      await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    } else {
      await $.session.start({ cwd: 'C:/repo', surface: null, isInteractive: false } as never)
      await $.session.attach({ surface: 'desktop', clientId: 'app' } as never)
    }
    expect(await awayRow($, surface)).toBeUndefined()

    world.away = LEFT_AT
    await world.clock.advance(REFRESH_MS)
    expect((await awayRow($, surface))?.props.color).toBe('yellow')

    world.away = undefined
    await world.clock.advance(REFRESH_MS)
    expect(await awayRow($, surface)).toBeUndefined()
  })
}

test('the away row and phone line come up while the usage was never read', async ($, on) => {
  const world = rowWorld(on)
  world.isUsageDown = true
  world.away = LEFT_AT
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  expect(await awayRow($, 'terminal')).toBeDefined()
  expect(await phoneAnswer($)).toContain(`\n🟨 ${NOTICE}\n`)
})

test('the away row and phone line go away while the usage stopped answering', async ($, on) => {
  const world = rowWorld(on)
  world.away = LEFT_AT
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  expect(await awayRow($, 'terminal')).toBeDefined()

  world.isUsageDown = true
  world.away = undefined
  await world.clock.advance(REFRESH_MS)
  expect(await awayRow($, 'terminal')).toBeUndefined()
  expect(await phoneAnswer($)).not.toContain('away mode')
})

test('the phone text ends on the away line while away mode is on', async ($, on) => {
  const world = rowWorld(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  expect(await phoneAnswer($)).not.toContain('away mode')
  world.away = LEFT_AT
  expect(await phoneAnswer($)).toContain(`\n🟨 ${NOTICE}\n`)
})
