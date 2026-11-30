import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import { start, TASKS_DIR, world } from './world'

// The mod's cards draw under every row of the band, on its left edge.

const LONG = { timeoutMs: 15_000 }
const PROPS = { hasSurvey: false, isWorking: false, maxRows: 24, bodyColumns: 120 }
const OTHER_ROW = { plugin: 'session-facts', tree: { type: 'Box', props: { key: 'other-row' }, children: [] } }

async function armWithNothingPending($: Engine, on: Parameters<typeof world>[0]): Promise<void> {
  const seen = world(on)
  seen.hasTasksMod = true
  seen.files.set(`${TASKS_DIR}/${seen.sessionId}.json`, JSON.stringify({ session: seen.sessionId, tasks: [] }))
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: a card draws under every row, left-aligned`, LONG, async ($, on) => {
    await armWithNothingPending($, on)
    const band = await $.ui.mount({
      plugin: 'usage-guard',
      surface,
      component: 'AbovePromptList',
      props: { ...PROPS, rows: [OTHER_ROW] } as never,
    })
    const keys = (await band.findAll({ type: 'Box' })).map(found => found.key)
    expect(keys.indexOf('other-row')).toBeGreaterThanOrEqual(0)
    expect(keys.indexOf('usage-arm-question')).toBeGreaterThan(keys.indexOf('other-row'))
    const card = await band.find({ key: 'usage-arm-question' })
    expect(card?.props.alignSelf).toBeUndefined()
    expect(card?.props.width).toBe(64)
  })
}
