import { expect, test } from 'claude-code/testing'

import { DEVELOP_SHA, HEAD_SHA, type Seen, world } from './world'

// The second PR of a split Bindwright update opens without research when GitHub shows the base already holds the
// update's helper pin and the PR changes only what the base's bind record names.

const OPEN = 'gh pr create --repo o/r --head feature/x --base develop --title t --body-file b.md'
const RECORD = '.bindwright/pristine.json'
const RULES = ['.claude/rules/releases.md', '.claude/rules/git.md']
type Files = (string | [string, string])[]
const compare = (files: Files) => ({ status: 'ahead', behindBy: 0, files: [RECORD, ...files] })
const records = (base: string, head: string, headPaths = RULES) => ({
  [DEVELOP_SHA]: { version: base, paths: RULES },
  [HEAD_SHA]: { version: head, paths: headPaths },
})
// The base holds the 7.25.2 pin and a 7.25.0 record; the head moves the record to 7.25.2 and re-renders one rule.
const UPDATE: Partial<Seen> = {
  branchTips: { develop: DEVELOP_SHA },
  fileCompare: compare([RULES[0]!]),
  pins: { [DEVELOP_SHA]: '7.25.2' },
  records: records('7.25.0', '7.25.2'),
}
const withFiles = (files: Files): Partial<Seen> => ({ ...UPDATE, fileCompare: compare(files) })

type UpdateRow = { name: string; state?: Partial<Seen>; command?: string; refused: boolean }
const UPDATE_ROWS: UpdateRow[] = [
  { name: 'the rest of an update whose pin landed opens', refused: false },
  { name: 'a file no record names is refused', state: withFiles(['docs/notes.md']), refused: true },
  {
    name: 'a file only the base record names, as one the update removed, opens',
    state: {
      ...withFiles(['.claude/rules/old.md']),
      records: {
        ...records('7.25.0', '7.25.2'),
        [DEVELOP_SHA]: { version: '7.25.0', paths: [...RULES, '.claude/rules/old.md'] },
      },
    },
    refused: false,
  },
  {
    name: 'a file only the head record names is refused, since the PR writes that record',
    state: { ...withFiles(['src/app.js']), records: records('7.25.0', '7.25.2', [...RULES, 'src/app.js']) },
    refused: true,
  },
  { name: 'a rename from a path no record names is refused', state: withFiles([[RULES[0]!, 'x.md']]), refused: true },
  {
    name: 'a path holding a line break is read whole and refused',
    state: withFiles([RULES.join('\n')]),
    refused: true,
  },
  { name: 'a change to the pin itself is refused', state: withFiles(['.bindwright/helper.json']), refused: true },
  {
    name: 'a pin naming another version than the head record is refused',
    state: { ...UPDATE, pins: { [DEVELOP_SHA]: '7.25.1' } },
    refused: true,
  },
  {
    name: 'a record already at the pinned version is refused, as a later hand edit',
    state: { ...UPDATE, records: records('7.25.2', '7.25.2') },
    refused: true,
  },
  {
    name: 'a record moved back to an older pin is refused',
    state: { ...UPDATE, pins: { [DEVELOP_SHA]: '7.16.1' }, records: records('7.25.2', '7.16.1') },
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
    state: { ...UPDATE, fileCompare: { status: 'diverged', behindBy: 1, files: [RECORD] } },
    refused: true,
  },
  {
    name: 'a compare listing as many files as GitHub shows at most is refused',
    state: withFiles(Array.from({ length: 299 }, () => RULES[0]!)),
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
  {
    name: 'a quoted Windows path for the body opens',
    command: OPEN.replace('b.md', String.raw`"C:\Users\a\b.md"`),
    refused: false,
  },
  {
    name: 'a quoted backslash before `$` is refused, since the shell expands what follows',
    command: OPEN.replace('b.md', String.raw`"C:\$HOME\b.md"`),
    refused: true,
  },
  {
    name: 'a quoted word ending in a backslash is refused, since the backslash escapes the closing quote',
    command: OPEN.replace('b.md', String.raw`"C:\dir\"`),
    refused: true,
  },
  {
    name: 'a quoted word ending in two backslashes is refused, since the shell reads them as one',
    command: OPEN.replace('b.md', String.raw`"C:\dir\\"`),
    refused: true,
  },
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

test('a step before the command keeps the research, and the refusal says the command stands alone', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  Object.assign(seen, UPDATE)
  const answer = (await $.tool.call({ tool: 'Bash', command: `cd x; ${OPEN}` } as never)) as { deny?: string }
  expect(String(answer.deny)).toContain('5 more to go')
  expect(String(answer.deny)).toContain('no step such as a `cd` before it')
  expect(String(answer.deny)).toContain('not checked for either exemption')
})

test('a PR after the rest of an update still waits for its own research', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  Object.assign(seen, UPDATE)
  expect(await $.tool.call({ tool: 'Bash', command: OPEN } as never)).not.toHaveProperty('deny')
  seen.fileCompare = undefined
  const next = (await $.tool.call({ tool: 'Bash', command: OPEN } as never)) as { deny?: string }
  expect(String(next.deny)).toContain('5 more to go')
})
