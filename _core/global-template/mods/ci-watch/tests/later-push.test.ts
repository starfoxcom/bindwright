import { type Engine, expect, test } from 'claude-code/testing'

import { DEVELOP_SHA, OWN_WORK, type Seen, world } from './world'

// A push that changes the own work of an open PR this session watches waits for that round's research, as opening
// the PR did; a push that leaves the PR's own diff as it was, or sends nothing to its branch, goes on.

const LOCAL = 'refs/heads/feature/x'
const PUSH = 'git push origin feature/x'
const OPEN = 'gh pr create --base develop --title t --body-file b.md'
const NEW_WORK: Partial<Seen> = { ownWork: { [LOCAL]: 'other' } }
// A dry run whose only update is `line`, on REPO.
const dryRunOf = (line: string) => `To https://github.com/o/r.git\n${line}\nDone`
// The blob a changelog change starts from where the head leaves its base, and at the base's tip.
const HEAD_BLOB = '1111111'
const BASE_BLOB = '3333333'
// A base commit older than the base's tip, which a merge took before the base moved on.
const MERGED_SHA = 'b1'
// git's line for an update that replaces the branch's commits, as a push after an amend makes.
const FORCED = '+\trefs/heads/feature/x:refs/heads/feature/x\ta1...b2 (forced update)'
const PUSH_TO_FORK ='To git@github.com:me/r.git\n \trefs/heads/feature/x:refs/heads/feature/x\ta1..b2\nDone'
// git prints a change of type as a deletion and an addition under the same `diff --git` line.
const TYPE_CHANGE = [
  'diff --git a/f b/f\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-hello',
  'diff --git a/f b/f\nnew file mode 120000\nindex 0000000..2222222\n--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+target',
].join('\n')
type On = Parameters<typeof world>[0]

type Call = { tool: string; command: string; agentId?: string }
type PushRow = { name: string; state?: Partial<Seen>; call?: Partial<Call>; lookups?: number; refused: boolean }
const PUSH_ROWS: PushRow[] = [
  { name: 'a push that leaves the PR\'s own diff as it was, as a merge of its base, goes on', refused: false },
  { name: 'a push of new work is refused', state: NEW_WORK, refused: true },
  { name: 'a push of new work after five fresh lookups goes on', state: NEW_WORK, lookups: 5, refused: false },
  {
    name: 'a push whose new work only reindents the PR\'s own lines is refused',
    state: { ownWork: { [LOCAL]: OWN_WORK.replace('+new', '+  new') } },
    refused: true,
  },
  {
    name: 'a push whose new work only adds spaces at the end of the diff\'s last line is refused',
    state: { ownWork: { [LOCAL]: `${OWN_WORK}  ` } },
    refused: true,
  },
  {
    name: 'a push after a commit in the same command is refused when it sends the PR\'s branch, up to date now',
    state: { dryRun: dryRunOf('=\trefs/heads/feature/x:refs/heads/feature/x\t[up to date]') },
    call: { command: `git commit -m fix && ${PUSH}` },
    refused: true,
  },
  {
    name: 'a commit after the push in the same command leaves the push compared, and its own diff goes on',
    call: { command: `${PUSH} && git commit -m later` },
    refused: false,
  },
  {
    name: 'a push after a commit in the same command goes on when it sends another branch',
    state: { dryRun: dryRunOf('*\trefs/heads/feature/y:refs/heads/feature/y\t[new branch]') },
    call: { command: 'git commit -m fix && git push origin feature/y' },
    refused: false,
  },
  { name: 'a push on the PowerShell tool is refused', call: { tool: 'PowerShell' }, refused: true },
  { name: 'a push whose dry run fails is refused', state: { dryRun: null }, refused: true },
  {
    name: 'a push whose dry run does not finish its list is refused',
    state: { dryRun: 'To x/o/r.git' },
    refused: true,
  },
  { name: 'a push whose diff git cannot read is refused', state: { ownWork: { a1: null } }, refused: true },
  { name: 'an empty answer from git patch-id is refused, as no ID', state: { patchIdOut: '' }, refused: true },
  {
    name: 'a push is refused when GitHub has no tip for the PR\'s base',
    state: { isHeadMissing: true },
    refused: true,
  },
  {
    name: 'a push of another branch goes on, though the PR\'s local branch holds new work',
    state: { ...NEW_WORK, dryRun: dryRunOf('*\trefs/heads/feature/y:refs/heads/feature/y\t[new branch]') },
    call: { command: 'git push origin feature/y' },
    refused: false,
  },
  {
    name: 'a push that sends another branch to the PR\'s, as under push.default=upstream, is compared',
    state: {
      ownWork: { 'refs/heads/feature/y': 'other' },
      dryRun: dryRunOf(' \trefs/heads/feature/y:refs/heads/feature/x\ta1..b2'),
    },
    call: { command: 'git push' },
    refused: true,
  },
  {
    name: 'a push to the same branch name in another repo goes on',
    state: { ...NEW_WORK, dryRun: PUSH_TO_FORK },
    refused: false,
  },
  {
    name: 'an update the remote would reject goes on, since it changes nothing',
    state: { ...NEW_WORK, dryRun: dryRunOf('!\trefs/heads/feature/x:refs/heads/feature/x\t[rejected] (fetch first)') },
    refused: false,
  },
  {
    name: 'a push that deletes the PR\'s branch is refused',
    state: { dryRun: dryRunOf('-\t:refs/heads/feature/x\t[deleted]') },
    call: { command: 'git push origin :feature/x' },
    refused: true,
  },
  {
    name: 'an amend force-pushed to another branch goes on',
    state: { dryRun: dryRunOf(FORCED.replace(/feature\/x/g, 'feature/y')) },
    call: { command: 'git commit --amend --no-edit && git push --force-with-lease origin feature/y' },
    refused: false,
  },
  {
    name: 'new work force-pushed to the PR\'s branch is refused',
    state: { ...NEW_WORK, dryRun: dryRunOf(FORCED) },
    call: { command: 'git push --force-with-lease origin feature/x' },
    refused: true,
  },
  {
    name: 'the PR\'s own diff force-pushed to its branch, as after a rebase onto its base, goes on',
    state: { dryRun: dryRunOf(FORCED) },
    call: { command: 'git push -f origin feature/x' },
    refused: false,
  },
  { name: 'a push after the PR merged goes on', state: { ...NEW_WORK, prState: 'MERGED' }, refused: false },
  {
    name: 'a push of new work to a PR from a fork is refused, its branch matched in the fork',
    state: { ...NEW_WORK, headRepo: 'me/r', dryRun: PUSH_TO_FORK },
    refused: true,
  },
  {
    name: 'a push of new work through a remote that still names the repo\'s old name is refused',
    state: {
      ...NEW_WORK,
      renamedRepos: { 'o/old': 'o/r' },
      dryRun: 'To https://github.com/o/old.git\n \trefs/heads/feature/x:refs/heads/feature/x\ta1..b2\nDone',
    },
    refused: true,
  },
  { name: 'a push is refused under git older than 2.39', state: { gitVersion: 'git version 2.34.1' }, refused: true },
  {
    name: 'a diff that comes back with bytes that are not UTF-8 is refused, as one read alike',
    state: { ownWork: { [LOCAL]: 'diff --git a/x b/x\n+\uFFFD', a1: 'diff --git a/x b/x\n+\uFFFD' } },
    refused: true,
  },
  {
    name: 'a PR of more commits than gh lists is still compared, and a push of its own diff goes on',
    state: { prCommits: Array.from({ length: 120 }, (_, i) => i.toString(16).padStart(7, '0')) },
    refused: false,
  },
  { name: 'a subagent\'s push goes on', state: NEW_WORK, call: { agentId: 'helper' }, refused: false },
  {
    name: 'a merge of the base that kept both sides of a changelog conflict goes on',
    state: changelogMerge({ from: BASE_BLOB }),
    refused: false,
  },
  {
    name: 'other context lines in a file the base left alone are refused, as moved work',
    state: changelogMerge({ from: HEAD_BLOB }),
    refused: true,
  },
  ...['\r', ' '].map(mark => ({
    name: `a file header hidden after a ${JSON.stringify(mark)} inside a changed line is refused`,
    state: {
      ownWork: {
        [LOCAL]: `${OWN_WORK}${mark}diff --git a/q b/q\n+new`,
        a1: `${OWN_WORK}${mark}diff --git a/q b/q\n+old`,
      },
    },
    refused: true,
  })),
  {
    name: 'a changed line of its own in a file the base changed too is refused',
    state: changelogMerge({ from: BASE_BLOB, line: '+- mine, reworded' }),
    refused: true,
  },
  {
    name: 'a mode change added to a file the base changed too is refused, its changed lines alike',
    state: changelogMerge({ from: BASE_BLOB, mode: 'old mode 100644\nnew mode 100755\n' }),
    refused: true,
  },
  {
    name: 'other bytes for a binary file the base changed too are refused, as a file with no changed lines',
    state: {
      ownWork: { a1: binaryFile(HEAD_BLOB, '4444444'), [LOCAL]: binaryFile(BASE_BLOB, '5555555') },
    },
    refused: true,
  },
  {
    name: 'a binary file the base changed too, turned into a symlink, is refused though its link lines match',
    state: { ownWork: { a1: binaryToLink(HEAD_BLOB), [LOCAL]: binaryToLink(BASE_BLOB) } },
    refused: true,
  },
  {
    name: 'a merge of the base that folded a heading both sides added into the base\'s copy goes on',
    state: headingFold({ dropped: '+### Changed', keptAt: 0 }),
    refused: false,
  },
  {
    name: 'a merge that drops a changed line of the head into a context line the base did not add is refused',
    state: headingFold({ dropped: '+### Changed', keptAt: 0, baseAt: 11 }),
    refused: true,
  },
  {
    name: 'a fold into a base commit older than the base\'s tip goes on, read against the commit the merge took',
    state: headingFold({ dropped: '+### Changed', keptAt: 0, baseAt: 11, mergedAt: 3 }),
    refused: false,
  },
  {
    name: 'a fold into a line the merged base commit already had is refused, though the base\'s tip added one there',
    state: headingFold({ dropped: '+### Changed', keptAt: 0, mergedAt: 11 }),
    refused: true,
  },
  {
    name: 'a fold into a base line set apart from the head\'s lines by a line the base did not add is refused',
    state: headingFold({ dropped: '+### Changed', keptAt: 0, between: [' - theirs', ' unrelated'] }),
    refused: true,
  },
  {
    name: 'a fold of a head line that never sat beside the line it folds onto is refused, as a removed own line',
    state: headingFold({ dropped: '+### Changed', keptAt: 0, gap: 'between' }),
    refused: true,
  },
  {
    name: 'a merge that only drops the final newline of a line the head changed is refused',
    state: {
      ownWork: {
        a1: changelogFile(HEAD_BLOB, '@@ -5 +5 @@\n-end\n+end2'),
        [LOCAL]: changelogFile(BASE_BLOB, '@@ -6 +6 @@\n-end\n+end2\n\\ No newline at end of file'),
      },
    },
    refused: true,
  },
  {
    name: 'a merge of the base into a PR that turns a file into a symlink goes on, its two parts read as one file',
    state: { ownWork: { a1: TYPE_CHANGE, [LOCAL]: TYPE_CHANGE } },
    refused: false,
  },
]

// A binary file's diff from blob `from` to blob `to`: git prints no hunk for it.
function binaryFile(from: string, to: string): string {
  return `diff --git a/b.png b/b.png\nindex ${from}..${to} 100644\nBinary files a/b.png and b/b.png differ`
}

// A binary file at blob `from` turned into a symlink: its deletion and the link's addition, as two parts of one file.
function binaryToLink(from: string): string {
  return [
    `diff --git a/f b/f\ndeleted file mode 100644\nindex ${from}..0000000\nBinary files a/f and /dev/null differ`,
    'diff --git a/f b/f\nnew file mode 120000\nindex 0000000..2222222\n--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+target',
  ].join('\n')
}

// A changelog file's diff from `blob`, with `mode` lines above its index line.
function changelogFile(blob: string, hunk: string, mode = ''): string {
  return `diff --git a/C.md b/C.md\n${mode}index ${blob}..9999999 100644\n${hunk}`
}

// The PR adds a changelog line, and the base has since added one beside it.
function changelogMerge(
  { from, line = '+- mine', mode = '' }: { from: string; line?: string; mode?: string },
): Partial<Seen> {
  return {
    ownWork: {
      a1: changelogFile(HEAD_BLOB, '@@ -2,2 +2,3 @@\n ### Fixed\n+- mine\n - old'),
      [LOCAL]: changelogFile(from, `@@ -2,3 +2,4 @@\n ### Fixed\n${line}\n - base\n - old`, mode),
    },
    bareWork: { a1: changelogFile(HEAD_BLOB, '@@ -2,0 +3 @@\n+- mine') },
  }
}

// The PR and the base each added a `### Changed` heading with an entry under it, the base's from line `baseAt` of its
// tip, or of the older base commit the tip merged when `mergedAt` is set. The merged tip keeps the head's changed
// lines but `dropped`, which its diff shows as a context line at `keptAt` among them, line 3 of the commit it merged,
// followed by the context lines `between`.
function headingFold({ dropped, keptAt, baseAt = 3, mergedAt, between = [], gap }: {
  dropped: string; keptAt: number; baseAt?: number; mergedAt?: number; between?: string[]; gap?: string
}): Partial<Seen> {
  const head = ['+### Changed', '+- mine', '+- also mine']
  const tip = head.filter(line => line !== dropped)
  tip.splice(keptAt, 0, ` ${dropped.slice(1)}`, ...between)
  const baseFrom = (at: number) => changelogFile(HEAD_BLOB, `@@ -${at - 1},0 +${at},2 @@\n+### Changed\n+- theirs`)
  const bareWork: Record<string, string> = {
    a1: gap === undefined
      ? changelogFile(HEAD_BLOB, `@@ -2,0 +3,3 @@\n${head.join('\n')}`)
      : changelogFile(HEAD_BLOB, `@@ -2,1 +3,4 @@\n${head[0]}\n ${gap}\n${head.slice(1).join('\n')}`),
    [DEVELOP_SHA]: baseFrom(baseAt),
  }
  const state: Partial<Seen> = {
    branchTips: { develop: DEVELOP_SHA },
    ownWork: {
      a1: gap === undefined
        ? changelogFile(HEAD_BLOB, `@@ -2,1 +2,4 @@\n ## [Unreleased]\n${head.join('\n')}`)
        : changelogFile(HEAD_BLOB,
          `@@ -2,2 +2,5 @@\n ## [Unreleased]\n${head[0]}\n ${gap}\n${head.slice(1).join('\n')}`),
      [LOCAL]: changelogFile(BASE_BLOB, `@@ -2,3 +2,5 @@\n ## [Unreleased]\n${tip.join('\n')}\n - theirs`),
    },
    bareWork,
  }
  if (mergedAt !== undefined) {
    bareWork[MERGED_SHA] = baseFrom(mergedAt)
    state.forks = { [LOCAL]: MERGED_SHA }
  }
  return state
}

// The same push of the PR's own diff, written the ways a session writes it around its output.
const SHAPE_ROWS: { name: string; command: string; refused: boolean }[] = [
  { name: 'its output filtered', command: `${PUSH} 2>&1 | grep -v "^remote:" | head -3`, refused: false },
  { name: 'an echo and a comment after it', command: `${PUSH}; echo pushed # note`, refused: false },
  { name: 'an echo whose first word is push', command: `${PUSH} && echo push done`, refused: false },
  { name: 'its output filtered for the word push', command: `${PUSH} 2>&1 | grep push`, refused: false },
  {
    name: 'a step reading the word commit before it',
    command: `git status | grep commit && ${PUSH}`,
    refused: false,
  },
  { name: 'its output piped into a command that is no filter', command: `${PUSH} | sh`, refused: true },
  { name: 'a filter not reading a pipe', command: `${PUSH}; tail -1 log.txt`, refused: true },
  { name: 'a pipe into the push', command: `echo y | ${PUSH}`, refused: true },
  { name: 'a pipe into the push across a newline', command: `echo y |\n${PUSH}`, refused: true },
  { name: 'its output piped into a filter across a newline', command: `${PUSH} |\ntail -1`, refused: false },
  { name: 'a pipe that ends the command', command: `${PUSH} |`, refused: true },
  { name: 'a step that runs only when it fails', command: `${PUSH} || echo failed`, refused: true },
  { name: 'its errors sent to a file', command: `${PUSH} 2>log.txt`, refused: true },
  { name: 'a relative cd before it', command: `cd repo && ${PUSH}`, refused: true },
  { name: 'an absolute cd joined by `;`', command: `cd /p/repo; ${PUSH}`, refused: true },
  { name: 'an absolute cd through `..`', command: `cd /p/link/.. && git push origin pin`, refused: true },
  { name: 'an absolute cd, whose clone this one cannot compare', command: `cd /p/repo && ${PUSH}`, refused: true },
]
for (const row of SHAPE_ROWS) {
  test(`a push of the PR's own diff with ${row.name} ${row.refused ? 'is refused' : 'goes on'}`, async ($, on) => {
    await openPr($, on)
    const answer = (await $.tool.call({ tool: 'Bash', command: row.command } as never)) as { deny?: string }
    expect(answer.deny !== undefined).toBe(row.refused)
  })
}

// A push from another clone is read from where that clone's config sends it, with no dry run there, since a dry run
// contacts the remote and so runs what the clone configures for that before the command is approved.
const PINS = 'https://github.com/o/pins.git'
const ELSEWHERE_ROWS = [
  { name: 'to another repo goes on', folder: '/p/Repos/pins', urls: [PINS], refused: false },
  {
    name: 'that also sends to the PR\'s repo is refused',
    folder: '/p/Repos/pins',
    urls: [PINS, 'git@github.com:o/r.git'],
    refused: true,
  },
  {
    name: 'from a Windows drive path goes on',
    folder: '/c/Repos/pins',
    os: 'Windows_NT',
    urls: [PINS],
    refused: false,
  },
  { name: 'from a bare Windows drive is refused', folder: '/c', os: 'Windows_NT', urls: [PINS], refused: true },
]
// git runs `git -C <folder> push` as it runs the push after `cd <folder> &&`.
const SPELLINGS = [
  { name: 'after a cd', of: (folder: string) => `cd ${folder} && git push -q -u origin pin 2>&1 | grep -v "^remote:"` },
  { name: 'with -C', of: (folder: string) => `git -C ${folder} push -q -u origin pin 2>&1 | grep -v "^remote:"` },
]
for (const spelling of SPELLINGS) {
  for (const row of ELSEWHERE_ROWS) {
    test(`a push ${spelling.name} from another repo's clone ${row.name}, with no dry run made`, async ($, on) => {
      const { seen } = await openPr($, on)
      if (row.os) seen.env.OS = row.os
      // A bare `c:` is that drive's current folder: git would read the clone there.
      seen.pushUrls = { [row.os ? `c:${row.folder.slice(2)}` : row.folder]: { origin: row.urls } }
      const answer = (await $.tool.call({ tool: 'Bash', command: spelling.of(row.folder) } as never)) as {
        deny?: string
      }
      expect(answer.deny !== undefined).toBe(row.refused)
      expect(seen.dryRuns).toBeUndefined()
    })
  }
}

// Only one `-C <absolute folder>` right before `push`, and no `cd` beside it, is read as the push's folder. Each
// refused row names a folder that would go on if read as the push's folder (the session's own, or a clone that sends
// to another repo), so only the reading itself refuses it.
const VERB_ON = PUSH.replace(/^git /, '')
const GIT_FOLDER_ROWS = [
  {
    name: 'naming the session folder is compared, and its own diff goes on',
    command: `git -C C:/session ${VERB_ON}`,
    refused: false,
  },
  { name: 'with a relative folder is refused', command: `git -C pins ${VERB_ON}`, refused: true },
  { name: 'given twice is refused', command: `git -C C:/session -C C:/session ${VERB_ON}`, refused: true },
  { name: 'after a cd is refused', command: `cd C:/session && git -C C:/session ${VERB_ON}`, refused: true },
  { name: 'beside another option is refused', command: `git -c x=y -C C:/session ${VERB_ON}`, refused: true },
]
for (const row of GIT_FOLDER_ROWS) {
  test(`a push with -C ${row.name}`, async ($, on) => {
    const { seen } = await openPr($, on)
    seen.pushUrls = { pins: { origin: [PINS] } }
    const answer = (await $.tool.call({ tool: 'Bash', command: row.command } as never)) as { deny?: string }
    expect(answer.deny !== undefined).toBe(row.refused)
  })
}

// A `cd` into the folder the shell is in already (C:/session) moves nowhere, so the push is dry-run as one without it.
const TAG = 'git push origin v1.0.0'
const WINDOWS = 'Windows_NT'
const OWN_FOLDER_ROWS: { name: string; command: string; os?: string; state?: Partial<Seen>; refused: boolean }[] = [
  { name: 'as the session names it goes on', command: `cd C:/session && ${PUSH}`, refused: false },
  {
    name: 'of a tag goes on',
    command: `cd C:/session && ${TAG}`,
    state: { dryRun: dryRunOf('*\trefs/tags/v1.0.0:refs/tags/v1.0.0\t[new tag]') },
    refused: false,
  },
  { name: 'as a Git Bash drive path goes on', command: `cd /c/session && ${PUSH}`, os: WINDOWS, refused: false },
  {
    name: 'with a lower-case drive and a trailing slash on Windows goes on',
    command: `cd c:/session/ && ${PUSH}`,
    os: WINDOWS,
    refused: false,
  },
  { name: 'with backslashes on Windows goes on', command: `cd "C:\\session" && ${PUSH}`, os: WINDOWS, refused: false },
  { name: 'pushing new work is refused', command: `cd C:/session && ${PUSH}`, state: NEW_WORK, refused: true },
  { name: 'joined by `;` is refused', command: `cd C:/session; ${PUSH}`, refused: true },
  {
    name: 'with a trailing backslash off Windows, a character of the name, is refused',
    command: `cd 'C:/session\\' && ${PUSH}`,
    refused: true,
  },
  {
    name: 'differing past the drive letter only in case is refused',
    command: `cd C:/Session && ${PUSH}`,
    os: WINDOWS,
    refused: true,
  },
]
for (const row of OWN_FOLDER_ROWS) {
  test(`a push after a cd into the shell's own folder ${row.name}`, async ($, on) => {
    const { seen } = await openPr($, on)
    if (row.os) seen.env.OS = row.os
    Object.assign(seen, row.state)
    const answer = (await $.tool.call({ tool: 'Bash', command: row.command } as never)) as { deny?: string }
    expect(answer.deny !== undefined).toBe(row.refused)
  })
}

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

test('the dry run pushes the same names without their options, and both sides start from the base tip', async (
  $,
  on,
) => {
  const { seen } = await openPr($, on)
  seen.branchTips = { develop: DEVELOP_SHA }
  seen.diffRanges = []
  const push = { tool: 'Bash', command: 'git push -u origin feature/x' }
  expect(await $.tool.call(push as never)).not.toHaveProperty('deny')
  expect(seen.dryRuns).toEqual(['push --dry-run --porcelain --no-verify origin feature/x'])
  expect([...seen.diffRanges].sort()).toEqual([`${DEVELOP_SHA}..a1`, `${DEVELOP_SHA}..${LOCAL}`])
})

test('a push with no open watched PR makes no dry run', async ($, on) => {
  const { seen } = await openPr($, on)
  seen.prState = 'MERGED'
  expect(await $.tool.call({ tool: 'Bash', command: PUSH } as never)).not.toHaveProperty('deny')
  expect(seen.dryRuns).toBeUndefined()
})

test('a push of new work spends the lookups, so the next one waits for its own', async ($, on) => {
  const { seen, search } = await openPr($, on)
  seen.ownWork = { [LOCAL]: 'other' }
  for (const query of ['f', 'g', 'h', 'i', 'j']) await search(query)
  expect(await $.tool.call({ tool: 'Bash', command: PUSH } as never)).not.toHaveProperty('deny')
  seen.ownWork = { [LOCAL]: 'more' }
  expect(await $.tool.call({ tool: 'Bash', command: PUSH } as never)).toHaveProperty('deny')
})

// A branch name reused after its PR closed: gh answers with the closed PR, which is never watched.
for (const state of ['CLOSED', 'MERGED']) {
  test(`a push on a branch whose only PR is ${state} starts no watch`, async ($, on) => {
    const { seen } = world(on)
    seen.prState = state
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    await $.tool.call({ tool: 'Bash', command: PUSH } as never)
    const saved = JSON.parse(seen.files.get('C:/Users/me/.claude/mods-data/ci-watch/s1.json') ?? '{}')
    expect(saved.watches ?? []).toEqual([])
  })
}
