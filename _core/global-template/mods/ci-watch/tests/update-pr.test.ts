import { expect, test } from 'claude-code/testing'

import { type CompareFile, DEVELOP_SHA, HEAD_SHA, type Seen, world } from './world'

// The second PR of a split Bindwright update opens without research when GitHub shows the base already holds the
// update's helper pin and the PR changes only what the base's bind record names.

const OPEN = 'gh pr create --repo o/r --head feature/x --base develop --title t --body-file b.md'
const RECORD = '.bindwright/pristine.json'
const RULES = ['.claude/rules/releases.md', '.claude/rules/git.md']
type Files = CompareFile[]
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

// A recorded workflow file moves an action's pin from v1.0.1 to v1.0.2, beside a project doc with these patch lines.
const WORKFLOW = '.github/workflows/review.yml'
const SWAP = '@@ -4,2 +4,2 @@\n steps:\n-      - uses: a/review@v1.0.1\n+      - uses: a/review@v1.0.2'
const DOC = 'docs/ci.md'
const withDoc = (lines: string[], status?: string, workflowPatch = SWAP): Partial<Seen> => ({
  ...withFiles([
    { path: WORKFLOW, patch: workflowPatch },
    { path: DOC, status, patch: `@@ -3 +3 @@\n${lines.join('\n')}` },
  ]),
  records: { ...records('7.25.0', '7.25.2'), [DEVELOP_SHA]: { version: '7.25.0', paths: [...RULES, WORKFLOW] } },
})
// Two actions whose refs chain: one moves v1 to v2, the other v2 to v3.
const CHAINED = '@@ -4,2 +4,2 @@\n-  - uses: a/x@v1\n-  - uses: b/x@v2\n+  - uses: a/x@v2\n+  - uses: b/x@v3'
const DOC_SWAP =['-Runs `a/review@v1.0.1`, pinned at v1.0.1.', '+Runs `a/review@v1.0.2`, pinned at v1.0.2.']

type UpdateRow = { name: string; state?: Partial<Seen>; command?: string; refused: boolean; names?: string }
const UPDATE_ROWS: UpdateRow[] = [
  { name: 'the rest of an update whose pin landed opens', refused: false },
  {
    name: 'a file no record names is refused, and the refusal names it',
    state: withFiles(['docs/notes.md']),
    refused: true,
    names: 'docs/notes.md',
  },
  { name: 'a doc that only swaps the workflow pin the update swaps opens', state: withDoc(DOC_SWAP), refused: false },
  {
    name: 'a doc that swaps the pin and changes more is refused, and the refusal names it',
    state: withDoc([...DOC_SWAP, '+One more line.']),
    refused: true,
    names: DOC,
  },
  {
    name: 'a doc moving a ref along one chained swap opens, as the swaps are made at once',
    state: withDoc(['-Pinned at v1.', '+Pinned at v2.'], undefined, CHAINED),
    refused: false,
  },
  {
    name: 'a doc moving a ref along two chained swaps is refused',
    state: withDoc(['-Pinned at v1.', '+Pinned at v3.'], undefined, CHAINED),
    refused: true,
  },
  {
    name: 'a doc moving a ref that two actions move to different refs is refused',
    state: withDoc(['-Pinned at v1.', '+Pinned at v2.'], undefined, `${SWAP}\n-  - uses: b/x@v1\n+  - uses: b/x@v3`),
    refused: true,
  },
  {
    name: 'a doc swapping a pin no workflow file swaps is refused',
    state: withDoc(DOC_SWAP, undefined, SWAP.replaceAll('a/review', 'b/other')),
    refused: true,
  },
  {
    name: 'a new doc that names the new pin is refused',
    state: withDoc(['+Runs `a/review@v1.0.2`.'], 'added'),
    refused: true,
  },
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
    name: 'a quoted backslash before `$` is refused, since the shell drops that backslash',
    command: OPEN.replace('b.md', String.raw`"C:\$HOME\b.md"`),
    refused: true,
  },
  {
    name: 'a quoted word ending in a backslash is refused, since the backslash escapes the closing quote',
    command: OPEN.replace('b.md', String.raw`"C:\dir\"`),
    refused: true,
  },
  {
    name: 'a quoted pair of backslashes is refused, since the shell reads them as one',
    command: OPEN.replace('b.md', String.raw`"C:\\dir\b.md"`),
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
    if (row.names !== undefined) expect(String(answer.deny)).toContain(`these files keep the research`)
    if (row.names !== undefined) expect(String(answer.deny)).toContain(`\`${row.names}\``)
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

test('patches are asked for only where a pin swap is read, and never for an update of recorded files', async (
  $,
  on,
) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  Object.assign(seen, UPDATE)
  expect(await $.tool.call({ tool: 'Bash', command: OPEN } as never)).not.toHaveProperty('deny')
  expect(seen.patchPicks).toBeUndefined()
  Object.assign(seen, withDoc(DOC_SWAP))
  expect(await $.tool.call({ tool: 'Bash', command: OPEN } as never)).not.toHaveProperty('deny')
  expect(seen.patchPicks).toEqual([[WORKFLOW, DOC]])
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
