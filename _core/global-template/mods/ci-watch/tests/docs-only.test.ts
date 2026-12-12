import { expect, test } from 'claude-code/testing'

import { type CompareFile, DEVELOP_SHA, type Seen, world } from './world'

// A PR of only files the review gate passes without a review opens without research: Markdown, images and fonts
// outside the gate's always-reviewed paths and the project's own `triage.always_review` globs at the base's tip.

const OPEN = 'gh pr create --repo o/r --head feature/x --base develop --title t --body-file b.md'
const HANDOFF = ['HANDOFF_2026-12-04.md', 'docs/design-index.md', 'docs/map.png']
const SETTINGS = 'routine:\n  model: m   # pinned\ntriage:\n  always_review:   %s\n'
const settings = (value: string) => SETTINGS.replace('%s', value)
// The head left develop three commits ago, as a hand-off branch opened after other PRs merged, and develop holds the
// gate with these settings.
const docs = (files: CompareFile[], text = settings('')): Partial<Seen> => ({
  branchTips: { develop: DEVELOP_SHA },
  fileCompare: { status: 'diverged', behindBy: 3, files },
  gateSettings: { [DEVELOP_SHA]: text },
})

// The same PR into a develop that holds none of the gate's files, as in a project with AI review off.
const gateless = (files: CompareFile[]): Partial<Seen> => ({ ...docs(files), gateSettings: {} })

type Row = { name: string; state: Partial<Seen>; command?: string; refused: boolean }
const ROWS: Row[] = [
  { name: 'Markdown and an image, behind the base, open', state: docs(HANDOFF), refused: false },
  {
    name: 'docs on a head that holds the base tip open',
    state: { ...docs(HANDOFF), fileCompare: { status: 'ahead', behindBy: 0, files: HANDOFF } },
    refused: false,
  },
  { name: 'a path past the portable set is refused', state: docs(['docs/ſ.md']), refused: true },
  { name: 'a path the review workflow rewrites is refused', state: docs([' x.md']), refused: true },
  {
    name: 'a base without the gate script is refused',
    state: { ...docs(HANDOFF), isGateScriptMissing: true },
    refused: true,
  },
  {
    name: 'a base without gate settings is refused',
    state: { ...docs(HANDOFF), isGateSettingsMissing: true },
    refused: true,
  },
  {
    name: 'a base with only the gate workflow is refused',
    state: { ...docs(HANDOFF), isGateScriptMissing: true, isGateSettingsMissing: true },
    refused: true,
  },
  { name: 'docs into a base with no gate open', state: gateless(HANDOFF), refused: false },
  {
    name: 'docs into a base with no .github folder open',
    state: { ...gateless(HANDOFF), isGithubFolderMissing: true },
    refused: false,
  },
  { name: 'a CLAUDE.md into a base with no gate is refused', state: gateless(['CLAUDE.md']), refused: true },
  {
    name: 'a failed read of a base with no gate is refused',
    state: { ...gateless(HANDOFF), isGateSettingsDown: true },
    refused: true,
  },
  {
    name: 'a control character the gate trims after the section is refused',
    state: docs(HANDOFF, 'triage:\x1f\n  always_review: docs/\n'),
    refused: true,
  },
  {
    name: 'a settings line break the gate splits on is refused',
    state: docs(HANDOFF, 'triage:\r  always_review: docs/\n'),
    refused: true,
  },
  { name: 'docs outside the project globs open', state: docs(HANDOFF, settings('assets/, *.ttf')), refused: false },
  { name: 'a code file beside the docs is refused', state: docs([...HANDOFF, 'src/app.ts']), refused: true },
  { name: 'a CLAUDE.md is refused', state: docs(['sub/claude.md']), refused: true },
  { name: 'a rule under .claude/ is refused', state: docs(['.claude/rules/git.md']), refused: true },
  { name: 'the review guide is refused', state: docs(['.github/review-guide.md']), refused: true },
  { name: 'the review workflow is refused', state: docs(['.github/workflows/claude-code-review.yml']), refused: true },
  { name: 'a code file renamed to Markdown is refused', state: docs([['notes.md', 'notes.ts']]), refused: true },
  { name: 'a folder glob of the project is refused', state: docs(HANDOFF, settings('Docs/')), refused: true },
  { name: 'a quoted glob of the project is refused', state: docs(HANDOFF, settings('"*-index.md"')), refused: true },
  { name: 'settings the gate cannot read are refused', state: docs(HANDOFF, 'triage\n'), refused: true },
  { name: 'a glob the gate refuses is refused', state: docs(HANDOFF, settings('docs/[a]')), refused: true },
  {
    name: 'a failed read of the settings is refused',
    state: { ...docs(HANDOFF), isGateSettingsDown: true },
    refused: true,
  },
  {
    name: 'a command without its base is refused',
    state: docs(HANDOFF),
    command: OPEN.replace(' --base develop', ''),
    refused: true,
  },
]
for (const row of ROWS) {
  test(`opening a docs PR: ${row.name}`, async ($, on) => {
    const { seen } = world(on)
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    Object.assign(seen, row.state)
    const answer = (await $.tool.call({ tool: 'Bash', command: row.command ?? OPEN } as never)) as { deny?: string }
    if (row.refused) expect(String(answer.deny)).toContain('5 more to go')
    else expect(answer).not.toHaveProperty('deny')
  })
}
