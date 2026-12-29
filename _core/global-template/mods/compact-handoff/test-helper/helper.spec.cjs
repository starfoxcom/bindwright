// Run: node --test test-helper/helper.spec.cjs
'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')
const { tempFolder } = require('../../../../../engine/test/temp-folder.cjs')

const HELPER = path.join(__dirname, '..', 'scripts', 'helper.cjs')
const { PERSON_MARK, MOD_TAGS, INJECTED_LINE, ENGINE_TAGS } = require(HELPER)

// A config folder holding one session's transcript.
function configWith(records) {
  const config = tempFolder('compact-handoff-')
  fs.mkdirSync(path.join(config, 'projects', 'p'), { recursive: true })
  fs.writeFileSync(
    path.join(config, 'projects', 'p', 's1.jsonl'),
    records.map(r => JSON.stringify(r)).join('\n') + '\n',
  )
  return config
}

function transcript(records) {
  const out = execFileSync(process.execPath, [HELPER, 'persons', 's1'], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: configWith(records) },
    encoding: 'utf8',
  })
  return JSON.parse(out)
}

const user = text => ({ type: 'user', message: { role: 'user', content: text } })

test("the carried block and system lines are not read back as the person's messages", () => {
  const carried = `${PERSON_MARK}\n--- message ---\nkeep the parser strict`
  const found = transcript([
    user('first ask'),
    { type: 'system', subtype: 'compact_boundary' },
    { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'summary' } },
    user(carried),
    user('[SYSTEM NOTIFICATION] a background task ended'),
    user('<command-name>/clear</command-name>'),
    user('<system-reminder>context</system-reminder>'),
    user('now fix the tests'),
    // A message the person types may start with a `<` of its own.
    user('<details> renders empty on mobile, fix it'),
  ])
  assert.deepStrictEqual(found, ['now fix the tests', '<details> renders empty on mobile, fix it'])
})

const queued = prompt => ({
  type: 'attachment',
  attachment: { type: 'queued_command', prompt, origin: { kind: 'human' } },
})
const answer = text => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })

test('the same answer given twice is kept twice; a queued prompt recorded again is one message', () => {
  const found = transcript([
    user('yes'),
    answer('And the shadows too?'),
    user('yes'),
    queued('ship it'),
    user('ship it'),
  ])
  assert.deepStrictEqual(found, ['yes', 'yes', 'ship it'])
})

test("prompts the mods submit and the lines they attach are not the person's words", () => {
  const found = transcript([
    user('[ci-watch] #12: all 3 checks settled with no failure. Verify it is mergeable.'),
    user('[usage-guard] Plan usage limit nearly reached (automatic wrap-up).'),
    user('[shared-pc] The person approved your request: this session goes next on the PC.'),
    user('[skill-check] /close-session is not finished: no sign of the push.'),
    user('[tasks] Open: #1 Fix the parser (in progress).\n[session-facts] 2026-10-02 10:00 | ctx 40%'),
    user('keep the parser strict\n[tasks] Open: #1 Fix the parser.\n[session-facts] 2026-10-02 10:01 | ctx 41%'),
    user('[link](https://example.com) is the spec to follow'),
  ])
  assert.deepStrictEqual(found, ['keep the parser strict', '[link](https://example.com) is the spec to follow'])
})

test("a plugin's or a peer's prompt and the interrupt note are not the person's words", () => {
  const wake = 'The ci-watch plugin sent a message:\n[ci-watch] PR #229: failed.\n\nAddress the message above.'
  const found = transcript([
    { ...user(wake), origin: { kind: 'plugin', name: 'ci-watch' } },
    { ...user('from the templates session'), origin: { kind: 'peer' } },
    // A record from before the engine wrote `origin` is read by its text.
    user(wake),
    user('[Request interrupted by user]'),
    { ...user('keep going'), origin: { kind: 'human' } },
  ])
  assert.deepStrictEqual(found, ['keep going'])
})

test('a prompt typed mid-turn with images keeps its words', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
  const found = transcript([queued([{ type: 'text', text: 'look at this [Image #1]' }, image])])
  assert.deepStrictEqual(found, ['look at this [Image #1]'])
})

test("no transcript for the session is a failure, so the hook falls back to the compaction's list", () => {
  const run = spawnSync(process.execPath, [HELPER, 'persons', 'other-session'], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: configWith([user('first ask')]) },
    encoding: 'utf8',
  })
  assert.notStrictEqual(run.status, 0)
  assert.strictEqual(run.stdout.trim(), '')
})

test('the helper and the hooks module carry the same mark and the same injected-line pattern', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'register.ts'), 'utf8')
  const mark = /export const PERSON_MARK = "([^"]+)"/.exec(source)
  assert.ok(mark, 'PERSON_MARK found in register.ts')
  assert.strictEqual(mark[1], PERSON_MARK)
  // The same tag list, and the same pattern built from it.
  const tags = /export const MOD_TAGS = \[([^\]]+)\]/.exec(source)
  assert.ok(tags, 'MOD_TAGS found in register.ts')
  assert.deepStrictEqual(
    [...tags[1].matchAll(/'([^']+)'/g)].map(m => m[1]),
    MOD_TAGS,
  )
  const helperSource = fs.readFileSync(HELPER, 'utf8')
  const built = /INJECTED_LINE = (new RegExp\(.+\))\s*$/m
  assert.strictEqual(built.exec(source)?.[1], built.exec(helperSource)?.[1])
  // The engine's tags too.
  const engineTags = /export const ENGINE_TAGS = \[([^\]]+)\]/.exec(source)
  assert.ok(engineTags, 'ENGINE_TAGS found in register.ts')
  assert.deepStrictEqual(
    [...engineTags[1].matchAll(/'([^']+)'/g)].map(m => m[1]),
    ENGINE_TAGS,
  )
  const engineBuilt = /ENGINE_TAG = (new RegExp\(.+\))\s*$/m
  assert.strictEqual(engineBuilt.exec(source)?.[1], engineBuilt.exec(helperSource)?.[1])
  const notPerson = /NOT_PERSON = (\/.+\/)\s*$/m
  assert.ok(notPerson.exec(source), 'NOT_PERSON found in register.ts')
  assert.strictEqual(notPerson.exec(source)?.[1], notPerson.exec(helperSource)?.[1])
  // And both read the same fixture the same way.
  const hooksLine = new RegExp(INJECTED_LINE.source)
  for (const line of [
    '[tasks] Open: #1',
    '[ci-watch] #12: all checks settled',
    '[link](https://example.com)',
    '[x] done',
    '[wip] refactor the parser',
    'plain words',
  ]) {
    assert.strictEqual(hooksLine.test(line), INJECTED_LINE.test(line), line)
  }
  assert.ok(INJECTED_LINE.test('[tasks] Open: #1') && INJECTED_LINE.test('[ci-watch] #12: all checks settled'))
  // Lines the person types with a bracket tag of their own are their words.
  for (const line of ['[x] done', '[wip] refactor the parser', '[q] why is it slow', '[bug] crash on load']) {
    assert.ok(!INJECTED_LINE.test(line), line)
  }
})

const call = (id, name, input) => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
})
const result = (id, content, toolUseResult) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] },
  toolUseResult,
})

test('recall finds a tool answer where its row keeps it', () => {
  const config = configWith([
    call('t1', 'Bash', { command: 'a' }),
    result('t1', 'the plain answer', { stdout: 'kept beside it' }),
    call('repl_1', 'Bash', { command: 'b' }),
    result('repl_1', '', { stdout: 'a script answer', stderr: '', interrupted: false }),
    call('repl_2', 'mcp__docs__search', { query: 'c' }),
    result('repl_2', '', 'a string answer'),
    call('repl_3', 'Edit', { file_path: 'a.ts' }),
    result('repl_3', '', { filePath: 'a.ts', originalFile: 'the file before' }),
    call('repl_9', 'Write', { file_path: 'b.ts' }),
    result('repl_9', '', { type: 'create', filePath: 'b.ts', content: 'the written file', originalFile: null }),
    call('repl_10', 'Bash', { command: 'd' }),
    result('repl_10', '', {
      stdout: 'edited by sed',
      bashEditDiff: { files: [{ filePath: 'c.ts', hunks: [{ lines: ['+the patched line'] }] }] },
    }),
    call('repl_4', 'mcp__compact-handoff__recall', { query: 'old' }),
    result('repl_4', '', 'an echoed query'),
    call('repl_5', 'Read', { file_path: 'a.png' }),
    result('repl_5', [], { type: 'image', file: { base64: 'imagebytes'.repeat(1_500_000), type: 'image/png' } }),
    call('repl_7', 'Bash', { command: 'c' }),
    result('repl_7', '', { stdout: `data:image/png;base64,${'bashbytes'.repeat(30)}==`, isImage: true }),
    call('repl_8', 'mcp__docs__shot', {}),
    result('repl_8', '', [{ type: 'image', data: `${'mcpbytes'.repeat(30)}=` }]),
    call('repl_6', 'NotebookEdit', { notebook_path: 'a.ipynb' }),
    result('repl_6', '', { new_source: 'the new cell', original_file: 'cells before', updated_file: 'cells after' }),
    call('repl_11', 'NotebookEdit', { notebook_path: 'b.ipynb' }),
    result('repl_11', '', { error: 'no such cell', original_file: '', updated_file: '' }),
  ])
  const recalled = query =>
    execFileSync(process.execPath, [HELPER, 'recall', 's1', '8000', query], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: config },
      encoding: 'utf8',
    })
  const found = ['plain answer', 'script answer', 'string answer', 'image/png', 'edited by sed', 'no such cell']
  for (const query of found) assert.match(recalled(query), /\[line \d+ /, query)
  // The text beside a filled block, what a result keeps but never showed and recall's own answers are not hits.
  const unshown = [
    'kept beside', 'file before', 'written file', 'patched line', 'echoed query', 'new cell', 'cells before',
    'cells after', 'imagebytes', 'bashbytes', 'mcpbytes',
  ]
  for (const query of unshown) assert.doesNotMatch(recalled(query), /\[line /, query)
})
