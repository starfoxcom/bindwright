import { type Engine, expect, test } from 'claude-code/testing'

import { DEVELOP_SHA, type Seen, world } from './world'

// A push that changes the own work of an open PR this session watches waits for that round's research, as opening
// the PR did; a push that leaves the PR's own diff as it was goes on.

const LOCAL = 'refs/heads/feature/x'
const PUSH = 'git push origin feature/x'
const OPEN = 'gh pr create --base develop --title t --body-file b.md'
type On = Parameters<typeof world>[0]

type Call = { tool: string; command: string; agentId?: string }
type PushRow = { name: string; state?: Partial<Seen>; call?: Partial<Call>; lookups?: number; refused: boolean }
const PUSH_ROWS: PushRow[] = [
  { name: 'a push that leaves the PR\'s own diff as it was, as a merge of its base, goes on', refused: false },
  { name: 'a push of new work is refused', state: { ownWork: { [LOCAL]: 'other' } }, refused: true },
  {
    name: 'a push of new work after five fresh lookups goes on',
    state: { ownWork: { [LOCAL]: 'other' } },
    lookups: 5,
    refused: false,
  },
  {
    name: 'a push that commits in the same command is refused, since the branch does not hold that work yet',
    call: { command: `git commit -m fix && ${PUSH}` },
    refused: true,
  },
  {
    name: 'a push on the PowerShell tool is refused, as one it cannot compare',
    call: { tool: 'PowerShell' },
    refused: true,
  },
  { name: 'a push whose diff git cannot read is refused', state: { ownWork: { a1: null } }, refused: true },
  {
    name: 'a push from a clone that lacks the PR\'s head, as one of another repo, goes on',
    state: { ownWork: { [LOCAL]: 'other' }, missingCommits: ['a1'] },
    refused: false,
  },
  {
    name: 'a push of new work is refused when git cannot say whether the clone holds the PR\'s head',
    state: { ownWork: { [LOCAL]: 'other' }, isVerifyDown: true },
    refused: true,
  },
  {
    name: 'a push from a clone that lacks the PR\'s head is refused when a push setting may force or redirect it',
    state: { missingCommits: ['a1'], gitConfig: { 'C:/session': 'remote.origin.push\n+refs/heads/*:refs/heads/*\0' } },
    refused: true,
  },
  {
    name: 'an empty answer from git patch-id for a diff that is not empty is refused, as no ID',
    state: { patchIdOut: '' },
    refused: true,
  },
  {
    name: 'a push under push.default=upstream is refused, since it may send another branch to the PR\'s',
    state: { gitConfig: { 'C:/session': 'push.default\nupstream\0' } },
    refused: true,
  },
  {
    name: 'a push is refused when GitHub has no tip for the PR\'s base branch',
    state: { isHeadMissing: true },
    refused: true,
  },
  {
    name: 'a push after the PR merged goes on',
    state: { ownWork: { [LOCAL]: 'other' }, prState: 'MERGED' },
    refused: false,
  },
  {
    name: 'a push of another branch that holds none of the PR\'s commits goes on',
    state: {
      ownWork: { [LOCAL]: 'other' },
      checkedOut: { 'C:/session': 'feature/y' },
      history: { 'C:/session': [] },
      redRefs: { 'C:/session': '' },
    },
    call: { command: 'git push origin feature/y' },
    refused: false,
  },
  {
    name: 'a subagent\'s push goes on',
    state: { ownWork: { [LOCAL]: 'other' } },
    call: { agentId: 'helper' },
    refused: false,
  },
]

// The session researches and opens PR 7, which it then watches, so the lookups are spent.
async function openPr($: Engine, on: On) {
  const { seen } = world(on)
  on('tool.call', { tool: 'WebSearch' }, async () => ({ result: 'done' }))
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  const search = (query: string) => $.tool.call({ tool: 'WebSearch', query } as never)
  for (const query of ['a', 'b', 'c', 'd', 'e']) await search(query)
  expect(await $.tool.call({ tool: 'Bash', command: OPEN } as never)).not.toHaveProperty('deny')
  return { seen, search }
}

for (const row of PUSH_ROWS) {
  test(row.name, async ($, on) => {
    const { seen, search } = await openPr($, on)
    Object.assign(seen, row.state)
    for (let i = 0; i < (row.lookups ?? 0); i++) await search(`later ${i}`)
    const answer = (await $.tool.call({ tool: 'Bash', command: PUSH, ...row.call } as never)) as { deny?: string }
    expect(answer.deny !== undefined).toBe(row.refused)
    if (row.refused) expect(answer.deny).toContain('5 more to go')
  })
}

test('both sides are diffed from the tip GitHub shows for the base branch now', async ($, on) => {
  const { seen } = await openPr($, on)
  seen.branchTips = { develop: DEVELOP_SHA }
  seen.diffRanges = []
  expect(await $.tool.call({ tool: 'Bash', command: PUSH } as never)).not.toHaveProperty('deny')
  expect(seen.diffRanges).toEqual([`${DEVELOP_SHA}...${LOCAL}`, `${DEVELOP_SHA}...a1`])
})

test('a push of new work spends the lookups, so the next one waits for its own', async ($, on) => {
  const { seen, search } = await openPr($, on)
  seen.ownWork = { [LOCAL]: 'other' }
  for (const query of ['f', 'g', 'h', 'i', 'j']) await search(query)
  expect(await $.tool.call({ tool: 'Bash', command: PUSH } as never)).not.toHaveProperty('deny')
  seen.ownWork = { [LOCAL]: 'more' }
  expect(await $.tool.call({ tool: 'Bash', command: PUSH } as never)).toHaveProperty('deny')
})
