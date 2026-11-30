import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import { isBandListedOn } from '../hooks/register'
import { start, TASKS_DIR, world } from './world'

// The mod's cards draw under every row of the band, on its left edge.

const LONG = { timeoutMs: 15_000 }
const PROPS = { hasSurvey: false, isWorking: false, maxRows: 24, bodyColumns: 120 }
const OTHER_ROW = { plugin: 'session-facts', tree: { type: 'Box', props: { key: 'other-row' }, children: [] } }
const CARD = { key: 'usage-arm-question' }

async function armWithNothingPending($: Engine, on: Parameters<typeof world>[0], version?: string | null) {
  const seen = world(on)
  seen.version = version
  seen.hasTasksMod = true
  seen.files.set(`${TASKS_DIR}/${seen.sessionId}.json`, JSON.stringify({ session: seen.sessionId, tasks: [] }))
  await start($)
  await $.command.run({ command: 'usage-guard', args: 'arm 5h' } as never)
}

const mountBand = ($: Engine, surface: 'terminal' | 'desktop', component: 'AbovePrompt' | 'AbovePromptList') =>
  $.ui.mount({ plugin: 'usage-guard', surface, component, props: { ...PROPS, rows: [OTHER_ROW] } as never })

// Before 2.1.330, or with no version, the cards stay in the mod's own row.
test('the cards draw under every row from Claude Code 2.1.330', () => {
  const rows: [string, boolean][] = [
    ['2.1.287', false],
    ['2.1.329', false],
    ['2.1.330', true],
    ['2.1.330-dev', true],
    ['2.2.0', true],
    ['3.0.0', true],
    ['', false],
    ['next', false],
  ]
  for (const [base, isListed] of rows) expect([base, isBandListedOn(base)]).toEqual([base, isListed])
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: a card draws under every row, left-aligned`, LONG, async ($, on) => {
    await armWithNothingPending($, on)
    const band = await mountBand($, surface, 'AbovePromptList')
    const keys = (await band.findAll({ type: 'Box' })).map(found => found.key)
    expect(keys.indexOf('other-row')).toBeGreaterThanOrEqual(0)
    expect(keys.indexOf(CARD.key)).toBeGreaterThan(keys.indexOf('other-row'))
    const card = await band.find(CARD)
    expect(card?.props.alignSelf).toBeUndefined()
    expect(card?.props.width).toBe(64)
    expect(await (await mountBand($, surface, 'AbovePrompt')).findAll(CARD)).toHaveLength(1)
  })

  for (const [name, version] of [['before 2.1.330', '2.1.329'], ['with no version', null]] as const) {
    test(`${surface}: ${name} the card draws once, in the row`, LONG, async ($, on) => {
      await armWithNothingPending($, on, version)
      expect(await (await mountBand($, surface, 'AbovePrompt')).findAll(CARD)).toHaveLength(1)
      expect(await (await mountBand($, surface, 'AbovePromptList')).findAll(CARD)).toHaveLength(0)
    })
  }
}
