import { expect, test } from 'claude-code/testing'

import { DEVELOP_SHA, HEAD_SHA, type Seen, world } from './world'

// The second PR of a split Bindwright update opens without research when GitHub shows the base already holds the
// update's helper pin and the PR changes only what the bind record names.

const OPEN = 'gh pr create --repo o/r --head feature/x --base develop --title t --body-file b.md'
const RECORD = '.bindwright/pristine.json'
const RULES = ['.claude/rules/releases.md', '.claude/rules/git.md']
// The base holds the 7.25.2 pin and a 7.25.0 record; the head moves the record to 7.25.2 and re-renders one rule.
const UPDATE: Partial<Seen> = {
  branchTips: { develop: DEVELOP_SHA },
  fileCompare: { status: 'ahead', behindBy: 0, paths: [RECORD, '.claude/rules/releases.md'] },
  pins: { [DEVELOP_SHA]: '7.25.2' },
  records: { [DEVELOP_SHA]: { version: '7.25.0', paths: RULES }, [HEAD_SHA]: { version: '7.25.2', paths: RULES } },
}
const withPaths = (paths: string[]): Partial<Seen> => ({
  ...UPDATE,
  fileCompare: { status: 'ahead', behindBy: 0, paths: [RECORD, ...paths] },
})

type UpdateRow = { name: string; state?: Partial<Seen>; command?: string; refused: boolean }
const UPDATE_ROWS: UpdateRow[] = [
  { name: 'the rest of an update whose pin landed opens', refused: false },
  { name: 'a file no record names is refused', state: withPaths(['docs/notes.md']), refused: true },
  {
    name: 'a file only the base record names, as one the update removed, opens',
    state: {
      ...withPaths(['.claude/rules/old.md']),
      records: {
        [DEVELOP_SHA]: { version: '7.25.0', paths: [...RULES, '.claude/rules/old.md'] },
        [HEAD_SHA]: { version: '7.25.2', paths: RULES },
      },
    },
    refused: false,
  },
  { name: 'a rename from a path no record names is refused', state: withPaths([RULES[0]!, 'x.md']), refused: true },
  { name: 'a change to the pin itself is refused', state: withPaths(['.bindwright/helper.json']), refused: true },
  {
    name: 'a pin naming another version than the head record is refused',
    state: { ...UPDATE, pins: { [DEVELOP_SHA]: '7.25.1' } },
    refused: true,
  },
  {
    name: 'a record already at the pinned version is refused, as a later hand edit',
    state: {
      ...UPDATE,
      records: { [DEVELOP_SHA]: { version: '7.25.2', paths: RULES }, [HEAD_SHA]: { version: '7.25.2', paths: RULES } },
    },
    refused: true,
  },
  { name: 'a base without a pin is refused', state: { ...UPDATE, pins: {} }, refused: true },
  {
    name: 'a head without a record is refused',
    state: { ...UPDATE, records: { [DEVELOP_SHA]: { version: '7.25.0', paths: RULES } } },
    refused: true,
  },
  {
    name: 'a head that lacks the base tip is refused',
    state: { ...UPDATE, fileCompare: { status: 'diverged', behindBy: 1, paths: [RECORD] } },
    refused: true,
  },
  {
    name: 'a compare listing as many files as GitHub shows at most is refused',
    state: withPaths(Array.from({ length: 299 }, () => RULES[0]!)),
    refused: true,
  },
  {
    name: 'a base without a pull request rule is refused',
    state: { ...UPDATE, prRuleBranches: ['main'] },
    refused: true,
  },
  { name: 'a create without --base is refused', command: OPEN.replace(' --base develop', ''), refused: true },
  { name: 'a --base written as --base=value is refused', command: OPEN.replace('--base ', '--base='), refused: true },
  { name: 'a -B for the base is refused', command: OPEN.replace('--base', '-B'), refused: true },
  { name: 'a create naming two bases is refused', command: `${OPEN} --base main`, refused: true },
]
for (const row of UPDATE_ROWS) {
  test(`opening a PR with ${row.name}`, async ($, on) => {
    const { seen } = world(on)
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    Object.assign(seen, row.state ?? UPDATE)
    const answer = (await $.tool.call({ tool: 'Bash', command: row.command ?? OPEN } as never)) as { deny?: string }
    if (row.refused) expect(String(answer.deny)).toContain('5 more to go')
    else expect(answer).not.toHaveProperty('deny')
  })
}

test('a PR after the rest of an update still waits for its own research', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  Object.assign(seen, UPDATE)
  expect(await $.tool.call({ tool: 'Bash', command: OPEN } as never)).not.toHaveProperty('deny')
  seen.fileCompare = undefined
  const next = (await $.tool.call({ tool: 'Bash', command: OPEN } as never)) as { deny?: string }
  expect(String(next.deny)).toContain('5 more to go')
})
