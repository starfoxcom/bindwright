import { type Engine, expect, test } from 'claude-code/testing'

import { DEVELOP_SHA, HEAD_SHA, MAIN_SHA, MERGE_SHA, OWN_WORK, type Seen, world } from './world'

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
// A cascade's own commit: git's merge of main into develop.
const CASCADE_MERGE = [MERGE_SHA, DEVELOP_SHA, MAIN_SHA]
type PushRow = { name: string; state?: Partial<Seen>; call?: Partial<Call>; lookups?: number; refused: boolean }
const PUSH_ROWS: PushRow[] = [
  { name: 'a push that leaves the PR\'s own diff as it was, as a merge of its base, goes on', refused: false },
  { name: 'a push of new work is refused', state: NEW_WORK, refused: true },
  { name: 'a push of new work after five fresh lookups goes on', state: NEW_WORK, lookups: 5, refused: false },
  {
    name: 'a push that takes main into an open cascade again goes on, as its only own commits are git\'s merges',
    state: { ...NEW_WORK, localCommits: [CASCADE_MERGE] },
    refused: false,
  },
  {
    name: 'a push that leaves the PR with no commit of its own goes on',
    state: { ...NEW_WORK, localCommits: [] },
    refused: false,
  },
  {
    name: 'a push that adds a plain commit to a cascade is refused',
    state: { ...NEW_WORK, localCommits: [CASCADE_MERGE, [HEAD_SHA, MERGE_SHA]] },
    refused: true,
  },
  {
    name: 'a push of a cascade merge git does not rebuild, as one with an edit in it, is refused',
    state: { ...NEW_WORK, localCommits: [CASCADE_MERGE], trees: { [MERGE_SHA]: 'b'.repeat(40) } },
    refused: true,
  },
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
    name: 'a push that deletes the PR\'s branch by option is refused',
    state: { dryRun: dryRunOf('-\t:refs/heads/feature/x\t[deleted]') },
    call: { command: 'git push origin --delete feature/x' },
    refused: true,
  },
  {
    name: 'a push that deletes another branch, as a closed PR\'s, goes on',
    state: { ...NEW_WORK, dryRun: dryRunOf('-\t:refs/heads/feature/old\t[deleted]') },
    call: { command: 'git push origin --delete feature/old' },
    refused: false,
  },
  {
    name: 'a delete of another branch that names the commit it expects goes on',
    state: { ...NEW_WORK, dryRun: dryRunOf('-\t:refs/heads/feature/old\t[deleted]') },
    call: { command: `git push --force-with-lease=feature/old:${'a'.repeat(40)} origin --delete feature/old` },
    refused: false,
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
    name: 'a merge of the base into a PR that turns a file into a symlink goes on, its two parts read as one file',
    state: { ownWork: { a1: TYPE_CHANGE, [LOCAL]: TYPE_CHANGE } },
    refused: false,
  },
]

// The PR adds a changelog line, and the base has since added one beside it.
function changelogMerge({ from, line = '+- mine' }: { from: string; line?: string }): Partial<Seen> {
  const file = (blob: string, hunk: string) => `diff --git a/C.md b/C.md\nindex ${blob}..9999999 100644\n${hunk}`
  return {
    ownWork: {
      a1: file(HEAD_BLOB, '@@ -2,2 +2,3 @@\n ### Fixed\n+- mine\n - old'),
      [LOCAL]: file(from, `@@ -2,3 +2,4 @@\n ### Fixed\n${line}\n - base\n - old`),
    },
    bareWork: { a1: file(HEAD_BLOB, '@@ -2,0 +3 @@\n+- mine'), [LOCAL]: file(from, `@@ -2,0 +3 @@\n${line}`) },
  }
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

// A push that names no remote may go to any the other clone has, or to the one its config names for the branch.
const FORK = 'https://github.com/o/pins-fork.git'
const BARE_ROWS = [
  { name: 'whose remotes are all other repos goes on', remotes: { origin: [PINS], fork: [FORK] }, refused: false },
  {
    name: 'with a remote for the PR\'s repo is refused',
    remotes: { origin: [PINS], app: ['git@github.com:o/r.git'] },
    refused: true,
  },
  {
    name: 'whose branch pushes to an address no remote has is refused',
    remotes: { origin: [PINS] },
    pushRemote: 'https://github.com/o/r.git',
    refused: true,
  },
  { name: 'with no remote at all is refused', remotes: {}, refused: true },
  { name: 'with no branch checked out is refused', remotes: { origin: [PINS] }, pushRemote: null, refused: true },
]
for (const row of BARE_ROWS) {
  test(`a push naming no remote from a clone ${row.name}`, async ($, on) => {
    const { seen } = await openPr($, on)
    seen.pushUrls = { '/p/Repos/pins': row.remotes as Record<string, string[]> }
    if (row.pushRemote !== undefined) seen.pushRemote = { '/p/Repos/pins': row.pushRemote }
    const answer = (await $.tool.call({ tool: 'Bash', command: 'git -C /p/Repos/pins push' } as never)) as {
      deny?: string
    }
    expect(answer.deny !== undefined).toBe(row.refused)
  })
}

// An open PR of a Bindwright update moves to a newer release: the base's record now holds back a new text for the
// file, and the push brings the PR's copy to it.
const HELD = '.github/workflows/claude-code-review.yml'
const HELD_TEXT = 'name: review\non: push\n'
const HELD_FILE = { path: HELD, status: 'M', text: HELD_TEXT } as const
const HELD_ROWS: { name: string; state: Partial<Seen>; refused: boolean }[] = [
  { name: 'only the held file at the record\'s text goes on', state: { pushedFiles: [HELD_FILE] }, refused: false },
  {
    name: 'the held file at another text is refused',
    state: { pushedFiles: [{ ...HELD_FILE, text: `${HELD_TEXT}# mine\n` }] },
    refused: true,
  },
  {
    name: 'the held file beside other work is refused',
    state: { pushedFiles: [HELD_FILE, { path: 'src/x.ts', status: 'M', text: 'x' }] },
    refused: true,
  },
  {
    name: 'the held file removed is refused',
    state: { pushedFiles: [{ ...HELD_FILE, status: 'D' }] },
    refused: true,
  },
  {
    name: 'the held file from a branch without the base\'s tip is refused',
    state: { pushedFiles: [HELD_FILE], history: { 'C:/session': [] } },
    refused: true,
  },
  {
    name: 'the held file on a base without the pull request rule is refused',
    state: { pushedFiles: [HELD_FILE], prRuleBranches: [] },
    refused: true,
  },
]
for (const row of HELD_ROWS) {
  test(`a push that leaves the PR changing ${row.name}`, async ($, on) => {
    const { seen } = await openPr($, on)
    const base = { branchTips: { develop: DEVELOP_SHA }, held: { [DEVELOP_SHA]: { [HELD]: HELD_TEXT } } }
    Object.assign(seen, { ...NEW_WORK, ...base, ...row.state })
    const answer = (await $.tool.call({ tool: 'Bash', command: PUSH } as never)) as { deny?: string }
    expect(answer.deny !== undefined).toBe(row.refused)
  })
}

// A push from another clone that names one of its branches is read in that clone, by pushLandsUpdate alone.
const OTHER = '/p/other'
const FROM_OTHER = `git -C ${OTHER} push origin`
const OTHER_ROWS: { name: string; command: string; state?: Partial<Seen>; refused: boolean }[] = [
  { name: 'only the held file goes on', command: `${FROM_OTHER} feature/x`, refused: false },
  {
    name: 'other work too is refused',
    command: `${FROM_OTHER} feature/x`,
    state: { pushedFiles: [HELD_FILE, { path: 'src/x.ts', status: 'M', text: 'x' }] },
    refused: true,
  },
  { name: 'a branch that clone lacks is refused', command: `${FROM_OTHER} feature/y`, refused: true },
  { name: 'no named branch is refused', command: `git -C ${OTHER} push`, refused: true },
  { name: 'a deleted branch is refused', command: `${FROM_OTHER} --delete feature/x`, refused: true },
]
for (const row of OTHER_ROWS) {
  test(`a push from another clone to the PR's repo with ${row.name}`, async ($, on) => {
    const { seen } = await openPr($, on)
    const base = { branchTips: { develop: DEVELOP_SHA }, held: { [DEVELOP_SHA]: { [HELD]: HELD_TEXT } } }
    const clone = {
      pushUrls: { [OTHER]: { origin: ['https://github.com/o/r.git'] } },
      cloneTips: { [OTHER]: { 'feature/x': HEAD_SHA } },
      pushedFiles: [HELD_FILE],
    }
    Object.assign(seen, { ...NEW_WORK, ...base, ...clone, ...row.state })
    const answer = (await $.tool.call({ tool: 'Bash', command: row.command } as never)) as { deny?: string }
    expect(answer.deny !== undefined).toBe(row.refused)
  })
}

// An open PR with the rest of an update at 8.28.0 moves to 8.28.1: the base's pin already names it, and the push brings
// the head's record and the files it names to that release.
const RULE = '.claude/rules/git.md'
const ADDED = '.claude/hooks/new.py'
const RECORD_FILE = { path: '.bindwright/pristine.json', status: 'M', text: '{}' } as const
const RULE_FILE = { path: RULE, status: 'M', text: 'new rule\n' } as const
const ADDED_FILE = { path: ADDED, status: 'A', text: 'print(1)\n' } as const
const MOVED_UPDATE: Partial<Seen> = {
  branchTips: { develop: DEVELOP_SHA },
  pins: { [DEVELOP_SHA]: '8.28.1' },
  head: HEAD_SHA,
  records: { [DEVELOP_SHA]: { version: '8.27.0', paths: [RULE] }, [HEAD_SHA]: { version: '8.28.0', paths: [RULE] } },
  pushedRecord: { version: '8.28.1', files: { [RULE]: RULE_FILE.text, [ADDED]: ADDED_FILE.text } },
  pushedFiles: [RECORD_FILE, RULE_FILE, ADDED_FILE],
}
const MOVED_ROWS: { name: string; state?: Partial<Seen>; refused: boolean }[] = [
  { name: 'at the release its base pins goes on', refused: false },
  {
    name: 'with a recorded file the release dropped goes on',
    state: {
      pushedFiles: [RECORD_FILE, { ...RULE_FILE, status: 'D' }],
      pushedRecord: { version: '8.28.1', files: {} },
    },
    refused: false,
  },
  {
    name: 'without a recorded file the release still ships is refused',
    state: { pushedFiles: [RECORD_FILE, { ...RULE_FILE, status: 'D' }] },
    refused: true,
  },
  {
    name: 'with a recorded file edited by hand is refused',
    state: { pushedFiles: [RECORD_FILE, { ...RULE_FILE, text: 'mine\n' }] },
    refused: true,
  },
  {
    name: 'with a file tuned by hand before, which this push leaves alone, goes on',
    state: {
      pushedFiles: [RECORD_FILE, { ...RULE_FILE, text: 'mine\n' }, ADDED_FILE],
      pushChanges: [RECORD_FILE, ADDED_FILE],
    },
    refused: false,
  },
  {
    name: 'without a file it added before, which the release still ships, is refused',
    state: {
      pushedFiles: [RECORD_FILE, RULE_FILE],
      pushChanges: [RECORD_FILE, { ...ADDED_FILE, status: 'D' }],
      shownFiles: [RECORD_FILE, RULE_FILE, ADDED_FILE],
    },
    refused: true,
  },
  {
    name: 'with a recorded file put back to the base\'s older copy is refused',
    state: {
      pushedFiles: [RECORD_FILE, ADDED_FILE],
      pushChanges: [RECORD_FILE, { ...RULE_FILE, text: 'old rule\n' }],
      shownFiles: [RECORD_FILE, RULE_FILE, ADDED_FILE],
    },
    refused: true,
  },
  {
    name: 'with a file only a merge of the base brought in goes on',
    state: {
      pushedFiles: [RECORD_FILE, RULE_FILE],
      pushChanges: [RECORD_FILE, RULE_FILE, { path: 'src/x.ts', status: 'M', text: 'x' }],
      shownFiles: [RECORD_FILE, RULE_FILE],
    },
    refused: false,
  },
  {
    name: 'with a submodule only a merge of the base moved goes on',
    state: {
      pushedFiles: [RECORD_FILE, RULE_FILE],
      pushChanges: [RECORD_FILE, RULE_FILE, { path: 'vendor/lib', status: 'M', mode: '160000', text: '' }],
      shownFiles: [RECORD_FILE, RULE_FILE],
    },
    refused: false,
  },
  {
    name: 'with a recorded file put back to the base\'s symlink is refused',
    state: {
      pushedFiles: [RECORD_FILE, ADDED_FILE],
      pushChanges: [RECORD_FILE, { ...RULE_FILE, status: 'T', mode: '120000' }],
      shownFiles: [RECORD_FILE, RULE_FILE, ADDED_FILE],
    },
    refused: true,
  },
  {
    name: 'already at the release its PR shows is refused',
    state: {
      records: {
        [DEVELOP_SHA]: { version: '8.27.0', paths: [RULE] },
        [HEAD_SHA]: { version: '8.28.1', paths: [RULE] },
      },
    },
    refused: true,
  },
  {
    name: 'beside a file of its own is refused',
    state: { pushedFiles: [RECORD_FILE, RULE_FILE, { path: 'src/x.ts', status: 'M', text: 'x' }] },
    refused: true,
  },
  {
    name: 'with an added file changed after the update wrote it is refused',
    state: { pushedFiles: [RECORD_FILE, { ...ADDED_FILE, text: 'print(2)\n' }] },
    refused: true,
  },
  {
    name: 'at another release than its base pins is refused',
    state: { pushedRecord: { version: '8.28.2', files: {} } },
    refused: true,
  },
]
// The update's PR is open at the release its base pins, and the push changes one row of the credential inventory.
const INVENTORY = 'docs/security-posture.md'
const inventoryPush = (
  old: string, next: string, more: NonNullable<Seen['pushChanges']> = [], header = '',
): Partial<Seen> => {
  const file = { path: INVENTORY, status: 'M', text: `${next}\n` } as const
  return {
    records: { ...MOVED_UPDATE.records, [HEAD_SHA]: { version: '8.28.1', paths: [RULE] } },
    pushedFiles: [...MOVED_UPDATE.pushedFiles!, file],
    pushChanges: [file, ...more],
    localPatches: { [INVENTORY]: `${header}@@ -9,2 +9,2 @@\n |---|---|---|\n-${old}\n+${next}` },
  }
}
const INVENTORY_ROWS: typeof MOVED_ROWS = [
  {
    name: 'with blank and "not known yet" cells of its inventory filled goes on',
    state: inventoryPush('| Code host | | Not known yet |', '| Code host | The owner | No schedule |'),
    refused: false,
  },
  {
    name: 'with a filled cell of its inventory rewritten is refused',
    state: inventoryPush('| Code host | The owner | |', '| Code host | The team | No schedule |'),
    refused: true,
  },
  {
    name: 'with a "not known yet" cell of its inventory cleared is refused',
    state: inventoryPush('| Code host | Not known yet |', '| Code host | |'),
    refused: true,
  },
  {
    name: 'with its inventory filled and its mode changed is refused',
    state: inventoryPush('| Code host | |', '| Code host | The owner |', [], 'old mode 100644\nnew mode 100755\n'),
    refused: true,
  },
  {
    name: 'with a column added to its inventory is refused',
    state: inventoryPush('| Code host | |', '| Code host | The owner | Yearly |'),
    refused: true,
  },
  {
    name: 'with its inventory filled beside other work is refused',
    state: inventoryPush('| Code host | |', '| Code host | The owner |', [RULE_FILE]),
    refused: true,
  },
]
for (const row of [...MOVED_ROWS, ...INVENTORY_ROWS]) {
  test(`a push that leaves the PR an update ${row.name}`, async ($, on) => {
    const { seen } = await openPr($, on)
    Object.assign(seen, { ...NEW_WORK, ...MOVED_UPDATE, ...row.state })
    const answer = (await $.tool.call({ tool: 'Bash', command: PUSH } as never)) as { deny?: string }
    expect(answer.deny !== undefined).toBe(row.refused)
  })
}

test('a push among steps that are not plain git is told to run on its own, as its branch is not known', async (
  $, on,
) => {
  await openPr($, on)
  const mixed = 'python check.py; git push -u origin feature/y'
  const answer = (await $.tool.call({ tool: 'Bash', command: mixed } as never)) as { deny?: string }
  expect(String(answer.deny)).toContain('cannot tell which branch it carries')
  expect(String(answer.deny)).toContain('write it as `git push <remote> <branch>`')
  const alone = { tool: 'Bash', command: 'git push -u origin feature/y' }
  expect(await $.tool.call(alone as never)).not.toHaveProperty('deny')
})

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

test('a delete of a closed PR\'s branch keeps the lookups, so the rebuild\'s PR opens on them', async ($, on) => {
  const { seen, search } = await openPr($, on)
  seen.dryRun = dryRunOf('-\t:refs/heads/feature/old\t[deleted]')
  for (const query of ['f', 'g', 'h', 'i', 'j']) await search(query)
  const remove = { tool: 'Bash', command: 'git push origin --delete feature/old' }
  expect(await $.tool.call(remove as never)).not.toHaveProperty('deny')
  expect(seen.dryRuns).toEqual(['push --dry-run --porcelain --no-verify --delete origin feature/old'])
  expect(await $.tool.call({ tool: 'Bash', command: OPEN } as never)).not.toHaveProperty('deny')
})

test('a push with no open watched PR makes no dry run', async ($, on) => {
  const { seen } = await openPr($, on)
  seen.prState = 'MERGED'
  expect(await $.tool.call({ tool: 'Bash', command: PUSH } as never)).not.toHaveProperty('deny')
  expect(seen.dryRuns).toBeUndefined()
})

// Only a command that commits nothing and whose every push is a dry run is free: a real push beside it spends.
test('a dry-run push spends no lookups and waits for none', async ($, on) => {
  const { seen, search } = await openPr($, on)
  seen.ownWork = { [LOCAL]: 'other' }
  const run = (command: string) => $.tool.call({ tool: 'Bash', command } as never)
  for (const dryRun of ['git push --dry-run origin feature/x', 'git push -n', 'git -C C:/repo push --dry-run']) {
    expect(await run(dryRun)).not.toHaveProperty('deny')
  }
  expect(await run(`git push --dry-run && ${PUSH}`)).toHaveProperty('deny')
  for (const query of ['f', 'g', 'h', 'i', 'j']) await search(query)
  expect(await run('git push --dry-run origin feature/x')).not.toHaveProperty('deny')
  expect(await run(PUSH)).not.toHaveProperty('deny')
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
