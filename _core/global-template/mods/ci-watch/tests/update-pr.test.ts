import { expect, test } from 'claude-code/testing'

import { type CompareFile, DEVELOP_SHA, HEAD_SHA, MAIN_SHA, type Seen, world } from './world'

// A PR that lands a Bindwright update opens without research when GitHub shows its files are covered: the rest of an
// update whose pin the base holds, a helper pin moved to a published release, or held-back files at their held text,
// held back by the base's record or by that of another branch that requires a pull request.

const OPEN = 'gh pr create --repo o/r --head feature/x --base develop --title t --body-file b.md'
const RECORD = '.bindwright/pristine.json'
const PIN = '.bindwright/helper.json'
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
const DOC = 'docs/ci.txt'
const withDoc = (lines: string[], status?: string, workflowPatch = SWAP): Partial<Seen> => ({
  ...withFiles([
    { path: WORKFLOW, patch: workflowPatch },
    { path: DOC, status, patch: `@@ -3 +3 @@\n${lines.join('\n')}` },
  ]),
  records: { ...records('7.25.0', '7.25.2'), [DEVELOP_SHA]: { version: '7.25.0', paths: [...RULES, WORKFLOW] } },
})
// A file the update adds, which the base's record does not name yet, at the head text given; the head's record keeps
// the release's text for it unless `isKept` is false.
const ADDED = '.claude/hooks/stop-checks.py'
const ADDED_TEXT = 'print("checks")\n'
const withAdded = (headText: string, isKept = true): Partial<Seen> => ({
  ...withFiles([{ path: ADDED, status: 'added' }]),
  records: {
    ...records('7.25.0', '7.25.2'),
    [HEAD_SHA]: { version: '7.25.2', paths: [...RULES, ADDED], texts: isKept ? { [ADDED]: ADDED_TEXT } : {} },
  },
  headFiles: { [ADDED]: headText },
})
// A recorded file the release moved: the PR renames it, and the head's record keeps its text at the new path.
const MOVED = '.claude/rules/release-steps.md'
const withMoved = (headText: string, from = RULES[0]!): Partial<Seen> => ({
  ...withFiles([[MOVED, from]]),
  records: {
    ...records('7.25.0', '7.25.2'),
    [HEAD_SHA]: { version: '7.25.2', paths: [RULES[1]!, MOVED], texts: { [MOVED]: ADDED_TEXT } },
  },
  headFiles: { [MOVED]: headText },
})
// Two actions whose refs chain: one moves v1 to v2, the other v2 to v3.
const CHAINED = '@@ -4,2 +4,2 @@\n-  - uses: a/x@v1\n-  - uses: b/x@v2\n+  - uses: a/x@v2\n+  - uses: b/x@v3'
const DOC_SWAP = ['-Runs `a/review@v1.0.1`, pinned at v1.0.1.', '+Runs `a/review@v1.0.2`, pinned at v1.0.2.']

// A helper pin names its release's tarball by URL and SHA-256, and the release's asset carries that digest.
const UPSTREAM = 'starfoxcom/bindwright'
const SUM = 'b'.repeat(64)
const assetName = (version: string) => `bindwright-${version}.tgz`
const downloadUrl = (version: string, file = assetName(version)) =>
  `https://github.com/${UPSTREAM}/releases/download/v${version}/${file}`
const pinOf = (version: string, node: Record<string, string> = {}) => ({
  version,
  node: { file: assetName(version), url: downloadUrl(version), sha256: SUM, ...node },
})
// A release, draft or prerelease as its flags say, whose assets hold the digest the pin names.
const releaseOf = (
  version: string,
  flags: { draft?: boolean; prerelease?: boolean } = {},
  assets: Record<string, string | null> = { [assetName(version)]: `sha256:${SUM}` },
) => ({ [version]: { ...flags, assets } })
// The base holds the 8.5.1 pin and the PR moves it to the 8.6.0 release, changing nothing else.
const PIN_UPDATE: Partial<Seen> = {
  branchTips: { develop: DEVELOP_SHA },
  fileCompare: { status: 'ahead', behindBy: 0, files: [PIN] },
  pins: { [DEVELOP_SHA]: '8.5.1' },
  pinDocs: { [HEAD_SHA]: pinOf('8.6.0') },
  records: { [DEVELOP_SHA]: { version: '8.5.1', paths: RULES } },
  releases: { ...releaseOf('8.6.0'), ...releaseOf('8.5.1') },
}
const withPinDoc = (doc: unknown, extra: Partial<Seen> = {}): Partial<Seen> => ({
  ...PIN_UPDATE,
  pinDocs: { [HEAD_SHA]: doc },
  ...extra,
})

// The base holds no pin, so its record moves to a version GitHub holds as a published release.
const NO_PIN_UPDATE: Partial<Seen> = { ...UPDATE, pins: {}, releases: releaseOf('7.25.2', {}, {}) }

// Held-back files: the base's record holds each one's exact text, and the head copy must match it.
const WORKFLOW_TEXT = 'name: review\non: push\n'
const DOC_TEXT = 'Held doc.\n'
const heldState = (
  files: CompareFile[],
  held: Record<string, string>,
  headFiles: NonNullable<Seen['headFiles']>,
): Partial<Seen> => ({
  branchTips: { develop: DEVELOP_SHA },
  fileCompare: { status: 'ahead', behindBy: 0, files },
  held: { [DEVELOP_SHA]: held },
  headFiles,
})
const HELD_UPDATE = heldState([WORKFLOW], { [WORKFLOW]: WORKFLOW_TEXT }, { [WORKFLOW]: WORKFLOW_TEXT })
const WORKFLOW_HELD = { [WORKFLOW]: WORKFLOW_TEXT }
// The update landed on develop, and its held workflow file goes to main, whose record holds nothing back.
const OPEN_INTO_MAIN = OPEN.replace('--base develop', '--base main')
const HELD_INTO_MAIN: Partial<Seen> = { ...HELD_UPDATE, branchTips: { main: MAIN_SHA } }
const BOTH_HELD = { [WORKFLOW]: WORKFLOW_TEXT, [DOC]: DOC_TEXT }

// The routine review's workflow, merged before the rest of its update: the newest release's template leaves the line of
// branches open, and the base's copy holds the project's own, as the base's record keeps it.
const ROUTINE = '.github/workflows/claude-code-review.yml'
const TEMPLATE_CHOICE = [
  '<!-- TOGGLE:gitflow START -->', '    branches: [{{DEV_BRANCH}}, {{MAIN_BRANCH}}]', '<!-- TOGGLE:gitflow END -->',
  '<!-- TOGGLE:gitflow:off START -->', '    branches: [{{MAIN_BRANCH}}]', '<!-- TOGGLE:gitflow:off END -->', '',
].join('\n')
const routineText = (prompt: string, branches = '    branches: [develop, main]\n') =>
  `on:\n  pull_request:\n${branches}jobs:\n  prompt: ${prompt}\n`
const routineState = (headText: string, files: CompareFile[] = [ROUTINE], more: Partial<Seen> = {}): Partial<Seen> => ({
  branchTips: { develop: DEVELOP_SHA },
  fileCompare: { status: 'ahead', behindBy: 0, files },
  latestRelease: {
    tag: 'v8.30.0',
    files: { [`_core/project-template/${ROUTINE}.template`]: routineText('new', TEMPLATE_CHOICE) },
  },
  records: { [DEVELOP_SHA]: { version: '8.29.0', paths: [ROUTINE], texts: { [ROUTINE]: routineText('old') } } },
  baseFiles: { [DEVELOP_SHA]: { [ROUTINE]: routineText('old') } },
  headFiles: { [ROUTINE]: headText },
  ...more,
})

type UpdateRow = { name: string; state?: Partial<Seen>; command?: string; refused: boolean; names?: string }
// An update whose base has no ruleset requiring a pull request, only classic protection that counts or does not.
const classicBase = (counts: boolean): Partial<Seen> =>
  ({ ...UPDATE, prRuleBranches: ['main'], classicProtection: { develop: counts } })
const UPDATE_ROWS: UpdateRow[] = [
  { name: 'the rest of an update whose pin landed opens', refused: false },
  {
    name: 'a file no record names is refused, and the refusal names it',
    state: withFiles(['docs/notes.txt']),
    refused: true,
    names: 'docs/notes.txt',
  },
  {
    name: 'the bind answers and owned list the update changed beside it open',
    state: withFiles(['.bindwright/project.json', '.bindwright/owned']),
    refused: false,
  },
  {
    name: 'an owned list the update adds rather than edits is refused, and the refusal names it',
    state: withFiles([{ path: '.bindwright/owned', status: 'added' }]),
    refused: true,
    names: '.bindwright/owned',
  },
  {
    name: 'another .bindwright file edited in place is refused, and the refusal names it',
    state: withFiles(['.bindwright/notes.json']),
    refused: true,
    names: '.bindwright/notes.json',
  },
  {
    name: 'Markdown docs edited in place beside the update open',
    state: withFiles(['docs/ci.md', 'CLAUDE.md']),
    refused: false,
  },
  {
    name: 'a new Markdown doc is refused, and the refusal names it',
    state: withFiles([{ path: 'docs/new.md', status: 'added' }]),
    refused: true,
    names: 'docs/new.md',
  },
  {
    name: 'a Markdown doc edited beside a record that does not move is refused',
    state: { ...withFiles(['docs/ci.md']), records: records('7.25.2', '7.25.2') },
    refused: true,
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
  {
    name: 'a file the update adds with the text the head record keeps opens',
    state: withAdded(ADDED_TEXT),
    refused: false,
  },
  {
    name: 'an added file changed after the update wrote it is refused, and the refusal names it',
    state: withAdded(ADDED_TEXT.replace('checks', 'checkz')),
    refused: true,
    names: ADDED,
  },
  {
    name: 'an added file the head record keeps no text for is refused',
    state: withAdded(ADDED_TEXT, false),
    refused: true,
  },
  {
    name: 'a recorded file moved with the text the head record keeps opens',
    state: withMoved(ADDED_TEXT),
    refused: false,
  },
  {
    name: 'a recorded file moved and changed is refused, and the refusal names it',
    state: withMoved('print("mine")\n'),
    refused: true,
    names: MOVED,
  },
  {
    name: 'a file no record names, moved to a path the head record keeps, is refused',
    state: withMoved(ADDED_TEXT, 'src/rules.md'),
    refused: true,
  },
  { name: 'a rename from a path no record names is refused', state: withFiles([[RULES[0]!, 'x.md']]), refused: true },
  {
    name: 'a path holding a line break is read whole and refused',
    state: withFiles([RULES.join('\n')]),
    refused: true,
  },
  { name: 'a change to the pin itself is refused', state: withFiles([PIN]), refused: true },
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
    name: 'a compare listing as many files as GitHub shows at most is refused',
    state: withFiles(Array.from({ length: 299 }, () => RULES[0]!)),
    refused: true,
  },
  {
    name: 'a base without a pull request rule is refused',
    state: { ...UPDATE, prRuleBranches: ['main'] },
    refused: true,
  },
  {
    name: 'a base whose classic protection counts as requiring a pull request opens',
    state: classicBase(true),
    refused: false,
  },
  { name: 'a base whose classic protection does not count is refused', state: classicBase(false), refused: true },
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

const HELD_ROWS: UpdateRow[] = [
  {
    name: 'the held workflow file whose head content equals the held text opens',
    state: HELD_UPDATE,
    refused: false,
  },
  {
    name: 'a held path that is a link to another file with the held text is refused, as GitHub serves another blob',
    state: heldState([WORKFLOW], WORKFLOW_HELD, { [WORKFLOW]: { text: WORKFLOW_TEXT, servedFrom: DOC } }),
    refused: true,
  },
  {
    name: 'an added held file whose head content equals the held text opens',
    state: heldState([{ path: WORKFLOW, status: 'added' }], WORKFLOW_HELD, WORKFLOW_HELD),
    refused: false,
  },
  {
    name: 'held files that all match open together',
    state: heldState([WORKFLOW, DOC], BOTH_HELD, BOTH_HELD),
    refused: false,
  },
  {
    name: 'a held file beside a Markdown doc edited in place opens',
    state: heldState([WORKFLOW, 'docs/ci.md'], WORKFLOW_HELD, WORKFLOW_HELD),
    refused: false,
  },
  {
    name: 'a held file beside a new Markdown doc is refused',
    state: heldState([WORKFLOW, { path: 'docs/new.md', status: 'added' }], WORKFLOW_HELD, WORKFLOW_HELD),
    refused: true,
  },
  {
    name: 'a held file whose head content differs by one character is refused',
    state: heldState([WORKFLOW], WORKFLOW_HELD, { [WORKFLOW]: WORKFLOW_TEXT.replace('review', 'reviem') }),
    refused: true,
  },
  {
    name: 'a held file changed beside a file the record does not hold back is refused',
    state: heldState([WORKFLOW, DOC], WORKFLOW_HELD, BOTH_HELD),
    refused: true,
  },
  {
    name: 'a file the record does not hold back is refused',
    state: heldState([DOC], { [WORKFLOW]: WORKFLOW_TEXT }, { [DOC]: DOC_TEXT }),
    refused: true,
  },
  {
    name: 'a renamed held path is refused',
    state: heldState([[WORKFLOW, '.github/workflows/ci.yml']], WORKFLOW_HELD, WORKFLOW_HELD),
    refused: true,
  },
  {
    name: 'a removed held path is refused',
    state: heldState([{ path: WORKFLOW, status: 'removed' }], { [WORKFLOW]: WORKFLOW_TEXT }, {}),
    refused: true,
  },
  {
    name: 'a held file with no copy at the head is refused',
    state: heldState([WORKFLOW], { [WORKFLOW]: WORKFLOW_TEXT }, {}),
    refused: true,
  },
  {
    name: 'a held file on a base without the pull request rule is refused',
    state: { ...HELD_UPDATE, prRuleBranches: ['main'] },
    refused: true,
  },
  {
    name: 'a held file into main at the text develop\'s record holds back opens',
    state: HELD_INTO_MAIN,
    command: OPEN_INTO_MAIN,
    refused: false,
  },
  {
    name: 'a held file into main at a text develop\'s record does not hold back is refused',
    state: { ...HELD_INTO_MAIN, headFiles: { [WORKFLOW]: WORKFLOW_TEXT.replace('review', 'reviem') } },
    command: OPEN_INTO_MAIN,
    refused: true,
  },
  {
    name: 'a held file into main is refused when the branch holding it back lacks the pull request rule',
    state: { ...HELD_INTO_MAIN, prRuleBranches: ['main'] },
    command: OPEN_INTO_MAIN,
    refused: true,
  },
  {
    name: 'a held file is refused when only the PR\'s own head branch holds it back',
    state: {
      ...HELD_INTO_MAIN,
      protectedShas: { main: MAIN_SHA, 'feature/x': HEAD_SHA },
      prRuleBranches: ['main', 'feature/x'],
      held: { [HEAD_SHA]: WORKFLOW_HELD },
    },
    command: OPEN_INTO_MAIN,
    refused: true,
  },
]

const PIN_ROWS: UpdateRow[] = [
  { name: 'a pin naming a published release with matching URL and digest opens', state: PIN_UPDATE, refused: false },
  {
    name: 'a pin that is a link to another file holding a valid pin is refused, as GitHub serves another blob',
    state: {
      ...PIN_UPDATE,
      headFiles: { [PIN]: { text: JSON.stringify(pinOf('8.6.0')), servedFrom: 'plugin/helper.json' } },
    },
    refused: true,
  },
  {
    name: 'a first pin naming a published release opens',
    state: { ...PIN_UPDATE, pins: {} },
    refused: false,
  },
  {
    name: 'a pin whose sha256 is not the asset digest is refused',
    state: withPinDoc(pinOf('8.6.0', { sha256: 'c'.repeat(64) })),
    refused: true,
  },
  {
    name: 'a pin whose URL names another release is refused',
    state: withPinDoc(pinOf('8.6.0', { url: downloadUrl('8.5.1') })),
    refused: true,
  },
  {
    name: 'a pin naming an asset the release does not hold is refused',
    state: withPinDoc(pinOf('8.6.0', { file: 'other.tgz', url: downloadUrl('8.6.0', 'other.tgz') })),
    refused: true,
  },
  {
    name: 'a pin entry with an extra key is refused',
    state: withPinDoc(pinOf('8.6.0', { size: '1' })),
    refused: true,
  },
  {
    name: 'a pin whose asset has no digest is refused',
    state: withPinDoc(pinOf('8.6.0'), { releases: releaseOf('8.6.0', {}, { [assetName('8.6.0')]: null }) }),
    refused: true,
  },
  {
    name: 'a pin naming a draft release is refused',
    state: withPinDoc(pinOf('8.6.0'), { releases: releaseOf('8.6.0', { draft: true }) }),
    refused: true,
  },
  {
    name: 'a pin naming a prerelease is refused',
    state: withPinDoc(pinOf('8.6.0'), { releases: releaseOf('8.6.0', { prerelease: true }) }),
    refused: true,
  },
  {
    name: 'a pin naming a version with no release is refused',
    state: withPinDoc(pinOf('8.6.0'), { releases: releaseOf('8.5.1') }),
    refused: true,
  },
  {
    name: 'a pin not after the base pin is refused',
    state: withPinDoc(pinOf('8.5.1'), { pins: { [DEVELOP_SHA]: '8.6.0' } }),
    refused: true,
  },
  {
    name: 'a pin whose version is not three numbers is refused',
    state: withPinDoc({ ...pinOf('8.6.0'), version: 'v8.6.0' }),
    refused: true,
  },
  {
    name: 'a pin beside another changed file is refused',
    state: { ...PIN_UPDATE, fileCompare: { status: 'ahead', behindBy: 0, files: [PIN, DOC] } },
    refused: true,
  },
]

const NO_PIN_ROWS: UpdateRow[] = [
  {
    name: 'a record moving to a published release with only recorded files opens',
    state: NO_PIN_UPDATE,
    refused: false,
  },
  {
    name: 'a record moving to a version with no release is refused',
    state: { ...UPDATE, pins: {}, releases: releaseOf('7.25.1') },
    refused: true,
  },
  {
    name: 'a record moving to a prerelease is refused',
    state: { ...NO_PIN_UPDATE, releases: releaseOf('7.25.2', { prerelease: true }) },
    refused: true,
  },
  {
    name: 'a record moved back to an older published release is refused',
    state: { ...NO_PIN_UPDATE, records: records('7.25.2', '7.16.1'), releases: releaseOf('7.16.1') },
    refused: true,
  },
  {
    name: 'a base whose pin GitHub cannot list is refused, never taken for a base without one',
    state: { ...NO_PIN_UPDATE, isBindwrightFolderDown: true },
    refused: true,
  },
  {
    name: 'a first pin on a base whose pin GitHub cannot list is refused',
    state: { ...PIN_UPDATE, pins: {}, isBindwrightFolderDown: true },
    refused: true,
  },
]

// A marketplace pins each plugin to its release archive; the PR moves one plugin to its next release.
const MARKET = '.claude-plugin/marketplace.json'
const archiveUrl = (repo: string, name: string, version: string) =>
  `https://github.com/${repo}/releases/download/v${version}/${name}-${version}.zip`
const pluginOf = (name: string, version: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `The ${name} plugin.`,
  version,
  source: { source: 'archive', url: archiveUrl(`starfoxcom/${name}`, name, version), sha256: SUM },
  ...extra,
})
const marketOf = (plugins: unknown[], owner = 'starfoxcom') => ({ name: 'wrights', owner: { name: owner }, plugins })
const BASE_MARKET = marketOf([pluginOf('bindwright', '8.11.0'), pluginOf('findwright', '2.8.0')])
// The head's file as written, its keys in the file's own order rather than the sorted order of the base read.
const marketState = (head: unknown, files: CompareFile[] = [MARKET]): Partial<Seen> => ({
  branchTips: { develop: DEVELOP_SHA },
  fileCompare: { status: 'ahead', behindBy: 0, files },
  marketplaces: { [DEVELOP_SHA]: BASE_MARKET },
  headFiles: { [MARKET]: JSON.stringify(head, null, 2) },
})
const movedTo = (version: string, source: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  marketOf([
    { ...pluginOf('bindwright', version, extra), source: { ...pluginOf('bindwright', version).source, ...source } },
    pluginOf('findwright', '2.8.0'),
  ])
const MARKET_ROWS: UpdateRow[] = [
  {
    name: 'one plugin moved to its next release archive opens',
    state: marketState(movedTo('8.12.0')),
    refused: false,
  },
  {
    name: 'a plugin moved beside a changed description is refused',
    state: marketState(movedTo('8.12.0', {}, { description: 'Other.' })),
    refused: true,
  },
  {
    name: 'two plugins moved at once are refused',
    state: marketState(marketOf([pluginOf('bindwright', '8.12.0'), pluginOf('findwright', '2.9.0')])),
    refused: true,
  },
  {
    name: 'a plugin moved to the same version is refused',
    state: marketState(movedTo('8.11.0', { sha256: 'c'.repeat(64) })),
    refused: true,
  },
  {
    name: 'a plugin moved back to an older version is refused',
    state: marketState(movedTo('8.10.0')),
    refused: true,
  },
  {
    name: 'an archive from another repo is refused',
    state: marketState(movedTo('8.12.0', { url: archiveUrl('someone/bindwright', 'bindwright', '8.12.0') })),
    refused: true,
  },
  {
    name: 'an archive under another file name is refused',
    state: marketState(movedTo('8.12.0', { url: archiveUrl('starfoxcom/bindwright', 'other', '8.12.0') })),
    refused: true,
  },
  {
    name: 'a digest that is not 64 hex digits is refused',
    state: marketState(movedTo('8.12.0', { sha256: 'xyz' })),
    refused: true,
  },
  {
    name: 'a plugin moved beside a change outside the plugins is refused',
    state: marketState({ ...movedTo('8.12.0'), owner: { name: 'someone' } }),
    refused: true,
  },
  {
    name: 'a plugin added to the marketplace is refused',
    state: marketState(marketOf([...BASE_MARKET.plugins, pluginOf('newwright', '1.0.0')])),
    refused: true,
  },
  {
    name: 'the marketplace beside another file is refused',
    state: marketState(movedTo('8.12.0'), [MARKET, 'README.md']),
    refused: true,
  },
  {
    name: 'a marketplace move on a base without the pull request rule is refused',
    state: { ...marketState(movedTo('8.12.0')), prRuleBranches: ['main'] },
    refused: true,
  },
]

const ROUTINE_ROWS: UpdateRow[] = [
  {
    name: 'the review workflow at the newest release\'s text opens',
    state: routineState(routineText('new')),
    refused: false,
  },
  {
    name: 'the review workflow beside a Markdown doc edited in place opens',
    state: routineState(routineText('new'), [ROUTINE, 'docs/reviews.md']),
    refused: false,
  },
  {
    name: 'the review workflow over the text an earlier update held back opens',
    state: routineState(routineText('new'), [ROUTINE], {
      held: { [DEVELOP_SHA]: { [ROUTINE]: routineText('held') } },
      baseFiles: { [DEVELOP_SHA]: { [ROUTINE]: routineText('held') } },
    }),
    refused: false,
  },
  {
    name: 'the review workflow into a branch whose record is behind its copy opens by another branch\'s record',
    state: routineState(routineText('new'), [ROUTINE], {
      branchTips: { main: MAIN_SHA },
      records: {
        [MAIN_SHA]: { version: '8.28.0', paths: [ROUTINE], texts: { [ROUTINE]: routineText('older') } },
        [DEVELOP_SHA]: { version: '8.29.0', paths: [ROUTINE], texts: { [ROUTINE]: routineText('old') } },
      },
      baseFiles: { [MAIN_SHA]: { [ROUTINE]: routineText('old') } },
    }),
    command: OPEN_INTO_MAIN,
    refused: false,
  },
  {
    name: 'the review workflow that drops a line of the project\'s own is refused',
    state: routineState(routineText('new'), [ROUTINE], {
      baseFiles: { [DEVELOP_SHA]: { [ROUTINE]: `${routineText('old')}  # mine\n` } },
    }),
    refused: true,
  },
  {
    name: 'the review workflow with a line of the project\'s own is refused',
    state: routineState(`${routineText('new')}  # mine\n`),
    refused: true,
  },
  {
    name: 'the review workflow that also changes which branches it runs for is refused',
    state: routineState(routineText('new', '    branches: [develop]\n')),
    refused: true,
  },
  {
    name: 'the review workflow with more than the branches where the template leaves them open is refused',
    state: routineState(routineText('new', '    branches: [develop, main]\n    types: [opened]\n')),
    refused: true,
  },
  {
    name: 'the review workflow beside another file is refused',
    state: routineState(routineText('new'), [ROUTINE, '.github/workflows/claude.yml']),
    refused: true,
  },
  {
    name: 'the review workflow is refused while the newest release cannot be read',
    state: routineState(routineText('new'), [ROUTINE], { latestRelease: undefined }),
    refused: true,
  },
]

for (const row of [...UPDATE_ROWS, ...ROUTINE_ROWS, ...HELD_ROWS, ...PIN_ROWS, ...NO_PIN_ROWS, ...MARKET_ROWS]) {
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

for (const [name, state, file] of [
  ['the rest of an update', UPDATE, RECORD],
  ['a held file', HELD_UPDATE, WORKFLOW],
] as const) {
  test(`${name} from a branch behind its base is told to merge the base in, not to research`, async ($, on) => {
    const { seen } = world(on)
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    Object.assign(seen, { ...state, fileCompare: { status: 'diverged', behindBy: 1, files: [file] } })
    const answer = (await $.tool.call({ tool: 'Bash', command: OPEN } as never)) as { deny?: string }
    expect(String(answer.deny)).toContain('`feature/x` is behind `develop`. Merge `develop` into it')
    expect(String(answer.deny)).not.toContain('more to go')
  })
}

test('a step before the command keeps the research, and the refusal says the command stands alone', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  Object.assign(seen, UPDATE)
  const answer = (await $.tool.call({ tool: 'Bash', command: `cd x; ${OPEN}` } as never)) as { deny?: string }
  expect(String(answer.deny)).toContain('5 more to go')
  expect(String(answer.deny)).toContain('no step before it but a')
  expect(String(answer.deny)).toContain('not checked for any exemption')
})

test('a cd into the shell\'s own folder before the command keeps the exemptions, and one elsewhere does not', async (
  $,
  on,
) => {
  const { seen } = world(on)
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  Object.assign(seen, UPDATE)
  const elsewhere = (await $.tool.call({ tool: 'Bash', command: `cd C:/other && ${OPEN}` } as never)) as {
    deny?: string
  }
  expect(String(elsewhere.deny)).toContain('not checked for any exemption')
  expect(await $.tool.call({ tool: 'Bash', command: `cd C:/session && ${OPEN}` } as never)).not.toHaveProperty('deny')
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
