// Run: node --test test-helper/sweep.spec.cjs
'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')

const SWEEP = path.join(__dirname, '..', 'scripts', 'sweep.cjs')
const { rootCandidates, cleanFolders, locate, sweepOnce, OutOfTime } = require(SWEEP)
const PROCESSES = path.join(__dirname, '..', 'scripts', 'processes.cjs')
const { parsePsProcesses, parseWindowsProcesses } = require(PROCESSES)
const NO_PROCESSES = path.join(__dirname, 'no-processes.cjs')
const RECORD = path.join(__dirname, '..', 'scripts', 'record.cjs')
const { LOG, ROTATED, PENDING, LOCK, MAX_LOG_BYTES, appendLog, writePending } = require(RECORD)
const DAY_MS = 24 * 60 * 60 * 1000
const IDLE_DAYS = 3
// The session the sweep runs for: its own folder is always live and never removed.
const OWN = '0f8c2b3a-1d4e-4f5a-9b6c-7d8e9f0a1b2c'
const CLOSED = '11111111-2222-4333-8444-555555555555'
const LIVE = '22222222-3333-4444-8555-666666666666'
// A session id in capitals: not a lowercase session id, so its folder is not one of the sweep's.
const UPPER_ID = 'ABCDEF12-3456-4789-8ABC-DEF123456789'
// A session whose `s/` folder name is the value its SHA-256 hash gives.
const HASHED = 'd43653db-3153-4783-b7dd-c339050a4f7e'
const HASHED_NAME = '215943793704'
// A pid no live process holds: past the 2^22 ceiling of Linux and the 99 999 of macOS, and far past
// what Windows hands out. An exited child's pid will not do, since Windows gives it to the next process.
const DEAD_PID = 2 ** 31 - 4
// The two files writeSession makes: 60 + 10 bytes.
const SESSION_BYTES = 70

// A config folder and a temp root holding this session's folder, with the record of the process that
// runs the sweep: the test runner stands for it.
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-sweep-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const fx = { base, root: path.join(base, 'claude'), sessions: path.join(base, 'sessions') }
  fs.mkdirSync(fx.sessions)
  writeSession(path.join(fx.root, 'own-project', OWN), 0)
  liveRecord(fx, OWN)
  return fx
}

// Sets every entry's mtime to `days` ago, children before their folder, so the folder keeps it. A
// link's own time is set with lutimes: utimes would age the target instead.
function ageTree(dir, days) {
  const at = (Date.now() - days * DAY_MS) / 1000
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) ageTree(entryPath, days)
    fs.lutimesSync(entryPath, at, at)
  }
  fs.utimesSync(dir, at, at)
}

function writeSession(dir, days) {
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'chat.jsonl'), 'x'.repeat(60))
  fs.writeFileSync(path.join(dir, 'sub', 'tool.txt'), 'y'.repeat(10))
  ageTree(dir, days)
}

// The session's transcript in the config folder's projects folder, its mtime `days` ago. The sweep
// reads only its stat, so a single byte is enough.
function writeTranscript(fx, sessionId, days, project = 'my-project', isJournaled = true) {
  if (isJournaled) {
    const journal = path.join(fx.base, 'mods-data', 'temp-sweep', 'sessions.txt')
    fs.mkdirSync(path.dirname(journal), { recursive: true })
    fs.appendFileSync(journal, `${sessionId}\n`)
  }
  const file = path.join(fx.base, 'projects', project, `${sessionId}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'x')
  const at = (Date.now() - days * DAY_MS) / 1000
  fs.utimesSync(file, at, at)
}

function writeRecord(fx, pid, body) {
  fs.writeFileSync(path.join(fx.sessions, `${pid}.json`), body)
}

function liveRecord(fx, sessionId, pid = process.pid, startedAt = msAgo(0)) {
  writeRecord(fx, pid, JSON.stringify({ sessionId, startedAt }))
}

function msAgo(days) {
  return Date.now() - days * DAY_MS
}

function sweep(fx, mode, idleDays = IDLE_DAYS) {
  const env = { ...process.env, CLAUDE_CODE_TMPDIR: fx.base }
  // The script runs with no Claude Code process listed, whatever runs on the test machine.
  const args = ['--require', NO_PROCESSES, SWEEP, mode, OWN, fx.sessions, String(idleDays)]
  return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', env }))
}

// Every path under a directory, relative and sorted: what a run left behind.
function listing(dir, prefix = '') {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => {
      const rel = path.join(prefix, entry.name)
      return entry.isDirectory() ? [rel, ...listing(path.join(dir, entry.name), rel)] : [rel]
    })
    .sort()
}

// Each closed folder with the session whose transcript is idle beside it.
const CLOSED_FOLDERS = [
  ['a project-hash folder', path.join('3f9a0c12', CLOSED), CLOSED],
  ['a project-slug folder', path.join('my-project', CLOSED), CLOSED],
  ['the s/ folder named by the session hash', path.join('s', HASHED_NAME), HASHED],
]

for (const [name, rel, transcriptId] of CLOSED_FOLDERS) {
  test(`a closed idle session in ${name} with an idle transcript is removed, and its bytes are reported`, t => {
    const fx = fixture(t)
    const dir = path.join(fx.root, rel)
    writeSession(dir, 5)
    writeTranscript(fx, transcriptId, 5)
    assert.strictEqual(sweep(fx, 'clean').freedBytes, SESSION_BYTES)
    assert.strictEqual(fs.existsSync(dir), false)
  })
}

test('the s/ folder name is the hash of the session it stands for, and a live one keeps it', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 's', HASHED_NAME)
  writeSession(dir, 5)
  writeTranscript(fx, HASHED, 5)
  liveRecord(fx, HASHED)
  assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
  assert.strictEqual(fs.existsSync(dir), true)
})

test('entries that are not session folders are never removed or counted as freeable', t => {
  const fx = fixture(t)
  const others = [
    path.join(fx.root, 'bash-edit-diff', CLOSED),
    path.join(fx.root, 'loose-project', 'not-a-session'),
    path.join(fx.root, 'loose-project', UPPER_ID),
    path.join(fx.root, 's', '12345'),
    path.join(fx.root, 's', 'notes'),
    path.join(fx.root, 's', CLOSED),
  ]
  for (const dir of others) writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  fs.writeFileSync(path.join(fx.root, 'notes.txt'), 'x')
  ageTree(fx.root, 5)
  const before = listing(fx.root)
  const result = sweep(fx, 'measure')
  assert.strictEqual(result.freeableBytes, 0)
  assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
  assert.deepStrictEqual(listing(fx.root), before)
})

// A folder goes only when its session is closed, its transcript and everything in it are idle.
const KEEP_OR_DROP = [
  ['closed and idle', { live: 'none', days: 5 }, false],
  ['closed and recent', { live: 'none', days: 1 }, true],
  ['live and idle', { live: 'alive', days: 5 }, true],
  ['a record of a dead process does not keep it', { live: 'dead', days: 5 }, false],
]

for (const [name, { live, days }, isKept] of KEEP_OR_DROP) {
  test(`a session folder that is ${name} is ${isKept ? 'kept' : 'removed'}`, t => {
    const fx = fixture(t)
    const dir = path.join(fx.root, 'proj', LIVE)
    writeSession(dir, days)
    writeTranscript(fx, LIVE, days)
    if (live === 'alive') liveRecord(fx, LIVE)
    if (live === 'dead') liveRecord(fx, LIVE, DEAD_PID)
    sweep(fx, 'clean')
    assert.strictEqual(fs.existsSync(dir), isKept)
  })
}

// A closed, idle folder stays when its session's transcript is missing or is not yet idle.
const KEPT_WITHOUT_IDLE_TRANSCRIPT = [
  ['no transcript of its session exists', undefined],
  ['its transcript is newer than the idle days', 1],
]

for (const [name, transcriptDays] of KEPT_WITHOUT_IDLE_TRANSCRIPT) {
  test(`a closed idle folder is kept when ${name}`, t => {
    const fx = fixture(t)
    const dir = path.join(fx.root, 'proj', CLOSED)
    writeSession(dir, 5)
    if (transcriptDays !== undefined) writeTranscript(fx, CLOSED, transcriptDays)
    assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
    assert.strictEqual(fs.existsSync(dir), true)
  })
}

// A running process may hold a session whose record names another id (after /clear), so its start
// bounds what is judged idle: a transcript written after that start is not the closed session's.
const START_BOUND = [
  ['its transcript is newer than the start of a live process', 5, 6, true],
  ['its transcript is older than the start of every live process', 5, 4, false],
]

for (const [name, transcriptDays, startedDays, isKept] of START_BOUND) {
  test(`a closed idle folder is ${isKept ? 'kept' : 'removed'} when ${name}`, t => {
    const fx = fixture(t)
    const dir = path.join(fx.root, 'proj', CLOSED)
    writeSession(dir, 5)
    writeTranscript(fx, CLOSED, transcriptDays)
    liveRecord(fx, LIVE, process.pid, msAgo(startedDays))
    sweep(fx, 'clean')
    assert.strictEqual(fs.existsSync(dir), isKept)
  })
}

test('a process that starts after a folder was judged keeps it when the clean reaches it', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  liveRecord(fx, LIVE, process.pid, msAgo(6))
  const closed = [{ dir, transcriptMtime: msAgo(5) }]
  cleanFolders({
    closed,
    sessionsDir: fx.sessions,
    sessionId: OWN,
    cutoff: msAgo(IDLE_DAYS),
    processes: [],
    idleDays: IDLE_DAYS,
  })
  assert.strictEqual(fs.existsSync(dir), true)
})

test('a clean past its deadline stops before the next folder, keeps it, and marks the pending list incomplete', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  const closed = [{ dir, transcriptMtime: msAgo(5) }]
  const pastDeadline = Date.now() - 1
  const result = cleanFolders({
    closed,
    sessionsDir: fx.sessions,
    sessionId: OWN,
    cutoff: msAgo(IDLE_DAYS),
    processes: [],
    idleDays: IDLE_DAYS,
    deadline: pastDeadline,
  })
  assert.deepStrictEqual(result, { freedBytes: 0, leftBytes: 0 })
  assert.strictEqual(fs.existsSync(dir), true)
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.strictEqual(pending.complete, false)
})

test('a measure past its time budget throws OutOfTime instead of reporting part of a walk', t => {
  const fx = fixture(t)
  const host = {
    env: { CLAUDE_CODE_TMPDIR: fx.base },
    tmpdir: os.tmpdir(),
    uid: process.getuid?.(),
    listProcesses: () => [],
  }
  const longAgo = Date.now() - 300 * 1000
  assert.throws(() => sweepOnce('measure', OWN, fx.sessions, IDLE_DAYS, host, longAgo), OutOfTime)
})

// Each case leaves the config folder's projects folder, or one project folder in it, missing or
// unreadable: the newest transcript of a session may not be found, so nothing may be judged idle.
const NO_PROJECTS_FOLDER = [
  ['a projects folder that is missing', () => undefined],
  ['a projects path that is a file', fx => fs.writeFileSync(path.join(fx.base, 'projects'), 'x')],
]
// chmod cannot take access away on Windows, nor from root, so the tests that need it are skipped there.
const CHMOD_WORKS = process.platform !== 'win32' && process.getuid?.() !== 0

test('a linked project folder deletes nothing, since it may hold the newer transcript', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  writeTranscript(fx, CLOSED, 0, 'linked-target')
  const target = path.join(fx.base, 'projects', 'linked-target')
  const elsewhere = path.join(fx.base, 'linked-elsewhere')
  fs.renameSync(target, elsewhere)
  fs.symlinkSync(elsewhere, path.join(fx.base, 'projects', 'linked'), 'junction')
  assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
  assert.strictEqual(fs.existsSync(dir), true)
})

const UNREAD_NAME = 'an unreadable project folder deletes nothing, since it may hold the newer transcript'
test(UNREAD_NAME, { skip: !CHMOD_WORKS }, t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  writeTranscript(fx, CLOSED, 0, 'other-project')
  const locked = path.join(fx.base, 'projects', 'other-project')
  fs.chmodSync(locked, 0o000)
  t.after(() => fs.chmodSync(locked, 0o700))
  assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
  assert.strictEqual(fs.existsSync(dir), true)
})

for (const [name, breakProjects] of NO_PROJECTS_FOLDER) {
  test(`with ${name} the sweep deletes nothing and frees nothing`, t => {
    const fx = fixture(t)
    const dir = path.join(fx.root, 'proj', CLOSED)
    writeSession(dir, 5)
    breakProjects(fx)
    assert.strictEqual(sweep(fx, 'measure').freeableBytes, 0)
    assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
    assert.strictEqual(fs.existsSync(dir), true)
  })
}

test('a recent file deep inside an old folder keeps the whole folder', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  fs.mkdirSync(path.join(dir, 'sub', 'deep'))
  fs.writeFileSync(path.join(dir, 'sub', 'deep', 'new.txt'), 'fresh')
  assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
  assert.strictEqual(fs.existsSync(dir), true)
})

test('a folder is idle once it is older than the idle days, not before', t => {
  const fx = fixture(t)
  const recent = path.join(fx.root, 'proj', CLOSED)
  const old = path.join(fx.root, 'proj', LIVE)
  writeSession(recent, 2)
  writeSession(old, 4)
  writeTranscript(fx, CLOSED, 2)
  writeTranscript(fx, LIVE, 4)
  sweep(fx, 'clean')
  assert.strictEqual(fs.existsSync(recent), true)
  assert.strictEqual(fs.existsSync(old), false)
})

test('a link inside an old folder is never followed: its target survives the clean', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  const victim = path.join(fx.base, 'victim')
  writeSession(victim, 5)
  // The link goes in before the folder is aged: creating it would otherwise make the folder recent.
  fs.mkdirSync(dir, { recursive: true })
  fs.symlinkSync(victim, path.join(dir, 'link'), 'junction')
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  sweep(fx, 'clean')
  assert.strictEqual(fs.existsSync(path.join(victim, 'chat.jsonl')), true)
  assert.strictEqual(fs.existsSync(dir), false)
})

// Each case leaves the layout unknown or the live set unreadable: nothing may be judged closed.
const UNSURE = [
  ['an empty record of a live process', fx => writeRecord(fx, process.pid, '')],
  ['an unparseable record of a live process', fx => writeRecord(fx, process.pid, '{not json')],
  ['a record with no session id of a live process', fx => writeRecord(fx, process.pid, '{}')],
  [
    'a record with no start time of a live process',
    fx => writeRecord(fx, process.pid, JSON.stringify({ sessionId: LIVE })),
  ],
  ['no sessions folder', fx => fs.rmSync(fx.sessions, { recursive: true })],
  ['no record of any live process', fx => fs.rmSync(path.join(fx.sessions, `${process.pid}.json`))],
]

for (const [name, breakSessions] of UNSURE) {
  test(`with ${name} the sweep deletes nothing and frees nothing`, t => {
    const fx = fixture(t)
    const dir = path.join(fx.root, 'proj', CLOSED)
    writeSession(dir, 5)
    writeTranscript(fx, CLOSED, 5)
    breakSessions(fx)
    assert.strictEqual(sweep(fx, 'measure').freeableBytes, 0)
    assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
    assert.strictEqual(fs.existsSync(dir), true)
  })
}

test('an empty record of a dead process is ignored, so the closed folder goes', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  writeRecord(fx, DEAD_PID, '')
  assert.strictEqual(sweep(fx, 'clean').freedBytes, SESSION_BYTES)
  assert.strictEqual(fs.existsSync(dir), false)
})

test('a temp root that is a link is never used, so the folders behind it survive', t => {
  const fx = fixture(t)
  const target = path.join(fx.base, 'elsewhere')
  fs.renameSync(fx.root, target)
  fs.symlinkSync(target, fx.root, 'junction')
  const dir = path.join(target, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  assert.strictEqual(sweep(fx, 'clean').root, null)
  assert.strictEqual(fs.existsSync(dir), true)
})

test('a temp root owned by another user is never used', t => {
  const fx = fixture(t)
  const owner = fs.statSync(fx.root).uid
  assert.strictEqual(locate([fx.root], OWN, owner + 1), null)
  assert.strictEqual(locate([fx.root], OWN, owner).root, fx.root)
})

test('with no folder of the session in any temp root, the root is null and nothing is touched', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  fs.rmSync(path.join(fx.root, 'own-project'), { recursive: true })
  const result = sweep(fx, 'clean')
  assert.deepStrictEqual(result, { root: null, totalBytes: 0, freeableBytes: 0, freedBytes: 0 })
  assert.strictEqual(fs.existsSync(dir), true)
})

test('the freeable bytes of a measure are the bytes the clean then frees', t => {
  const fx = fixture(t)
  writeSession(path.join(fx.root, 'proj', CLOSED), 5)
  writeTranscript(fx, CLOSED, 5)
  writeSession(path.join(fx.root, 's', HASHED_NAME), 5)
  writeTranscript(fx, HASHED, 5)
  const measured = sweep(fx, 'measure')
  assert.strictEqual(measured.freeableBytes, 2 * SESSION_BYTES)
  assert.strictEqual(sweep(fx, 'clean').freedBytes, measured.freeableBytes)
  assert.strictEqual(sweep(fx, 'measure').freeableBytes, 0)
})

// The temp roots to try, in order, for a uid and a temp folder: the uid spellings first under each base.
const ROOT_CASES = [
  [
    'a uid gives each base its claude-<uid> spelling before its claude one',
    { env: { CLAUDE_CODE_TMPDIR: '/env' }, tmpdir: '/os', uid: 1000 },
    ['/env/claude-1000', '/env/claude', '/os/claude-1000', '/os/claude', '/tmp/claude-1000', '/tmp/claude',
      '/private/tmp/claude-1000', '/private/tmp/claude'],
  ],
  [
    'no uid gives only the claude names',
    { env: { CLAUDE_CODE_TMPDIR: '/env' }, tmpdir: '/os' },
    ['/env/claude', '/os/claude'],
  ],
  [
    'a base reached twice is listed once',
    { env: {}, tmpdir: '/tmp', uid: 1000 },
    ['/tmp/claude-1000', '/tmp/claude', '/private/tmp/claude-1000', '/private/tmp/claude'],
  ],
]

for (const [name, { env, tmpdir, uid }, expected] of ROOT_CASES) {
  test(`root candidates: ${name}`, () => {
    assert.deepStrictEqual(rootCandidates(env, tmpdir, uid), expected.map(dir => path.resolve(dir)))
  })
}

test('a session this config folder never ran keeps its folder, as one written through a shared projects', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5, 'my-project', false)
  assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
  assert.strictEqual(fs.existsSync(dir), true)
  const journal = fs.readFileSync(path.join(fx.base, 'mods-data', 'temp-sweep', 'sessions.txt'), 'utf8')
  assert.deepStrictEqual(journal.trim().split(/\r?\n/), [OWN])
})

test('a projects folder that is a link, shared with another config folder, deletes nothing', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  const shared = path.join(fx.base, 'shared-projects')
  fs.renameSync(path.join(fx.base, 'projects'), shared)
  fs.symlinkSync(shared, path.join(fx.base, 'projects'), 'junction')
  assert.strictEqual(sweep(fx, 'clean').freedBytes, 0)
  assert.strictEqual(fs.existsSync(dir), true)
})

test('journal mode adds the session once and touches no temp, and a linked journal fails it', t => {
  const fx = fixture(t)
  const journal = path.join(fx.base, 'mods-data', 'temp-sweep', 'sessions.txt')
  const run = () => spawnSync(process.execPath, [SWEEP, 'journal', CLOSED, fx.sessions], { encoding: 'utf8' })
  const before = listing(fx.root)
  assert.strictEqual(run().status, 0)
  assert.strictEqual(run().status, 0)
  assert.deepStrictEqual(fs.readFileSync(journal, 'utf8').trim().split(/\r?\n/), [CLOSED])
  assert.deepStrictEqual(listing(fx.root), before)
  const elsewhere = path.join(fx.base, 'elsewhere.txt')
  fs.renameSync(journal, elsewhere)
  fs.symlinkSync(elsewhere, journal, 'file')
  assert.strictEqual(run().status, 1)
})

// The ps lstart column is printed in UTC, since the listing runs ps under TZ=UTC0.
const utc = stamp => Date.parse(`${stamp}Z`)
const STAMP = 'Fri Dec 12 10:04:29 2026'
const AT = utc('2026-12-12T10:04:29')
// The two ps listings for one process: its program name, and its command line.
const named = (pid, program) => `  ${pid} ${STAMP} ${program}`
const run = (pid, commandLine) => `  ${pid} ${commandLine}`

const PS_ROWS = [
  [
    'native claude, by its path and by its bare name',
    [named(101, '/home/user/.local/bin/claude'), '  102 Sat Dec 13 08:00:00 2026 claude'],
    [run(101, '/home/user/.local/bin/claude --resume'), run(102, 'claude')],
    [
      { pid: 101, startedAt: AT },
      { pid: 102, startedAt: utc('2026-12-13T08:00:00') },
    ],
  ],
  [
    'node running the npm package',
    [named(103, 'node')],
    [run(103, 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js')],
    [{ pid: 103, startedAt: AT }],
  ],
  [
    'a program path with a space, a versioned binary and a process titled with its version',
    [named(108, '/Users/a b/.local/bin/claude'), named(109, '2.1.346'), named(110, 'claude.exe')],
    [run(108, '/Users/a b/.local/bin/claude --resume'), run(109, '2.1.346'), run(110, 'claude')],
    [
      { pid: 108, startedAt: AT },
      { pid: 109, startedAt: AT },
      { pid: 110, startedAt: AT },
    ],
  ],
  [
    'a space-padded day',
    ['  104 Fri Dec  2 09:00:00 2026 claude'],
    [run(104, 'claude')],
    [{ pid: 104, startedAt: utc('2026-12-02T09:00:00') }],
  ],
  [
    'the Desktop app and programs that only name claude in their arguments are skipped',
    [
      named(111, '/Applications/Claude.app/Contents/MacOS/Claude'),
      named(112, '/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper'),
      named(113, 'tmux'),
      named(114, '/usr/bin/vim'),
      named(115, 'node'),
      named(116, 'node'),
    ],
    [
      run(111, '/Applications/Claude.app/Contents/MacOS/Claude /tmp/claude'),
      run(112, '/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper'),
      run(113, 'tmux new -s claude'),
      run(114, '/usr/bin/vim /home/user/claude'),
      run(115, 'node server.js'),
      run(116, 'node /home/user/claude-code-demo/server.js'),
    ],
    [],
  ],
  [
    'a matched line with a garbled date makes the listing unreadable',
    ['  107 Fri Dec 12 10:0x:29 2026 claude'],
    [run(107, 'claude')],
    undefined,
  ],
  ['a command line of another shape makes the listing unreadable', [named(117, 'claude')], ['garbled'], undefined],
  ['empty output has no processes', [], [], []],
]

for (const [name, names, commands, expected] of PS_ROWS) {
  test(`ps listing: ${name}`, () => {
    assert.deepStrictEqual(parsePsProcesses(names.join('\n'), commands.join('\n')), expected)
  })
}

// The PowerShell rows: each row is the JSON the script prints for the processes it matched.
const OWNER = 'HOST\\a'
const CLAUDE_EXE = {
  ProcessId: 201,
  Name: 'claude.exe',
  ExecutablePath: 'C:\\Users\\a\\.local\\bin\\claude.exe',
  CommandLine: 'C:\\Users\\a\\.local\\bin\\claude.exe',
  Owner: OWNER,
}
const NPM_NODE = {
  ProcessId: 202,
  Name: 'node.exe',
  ExecutablePath: 'C:\\node.exe',
  CommandLine: 'C:\\node.exe C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js',
  Owner: OWNER,
}
const OTHER_NODE = { ...NPM_NODE, ProcessId: 203, CommandLine: 'node.exe server.js' }
const DESKTOP_MSIX = 'C:\\Program Files\\WindowsApps\\Claude_1.7196.1.0_x64__pzs8sxrjxfjjc\\app\\Claude.exe'
const DESKTOP_SQUIRREL = 'C:\\Users\\a\\AppData\\Local\\AnthropicClaude\\app-0.9.0\\claude.exe'
const START = '2026-12-12T10:04:29.1234567Z'
const STARTED_AT = Date.UTC(2026, 11, 12, 10, 4, 29, 123)
const windowsRows = rows => JSON.stringify(rows.map(row => ({ ...row, Start: START })))

const WINDOWS_ROWS = [
  ['claude.exe, as a JSON array', windowsRows([CLAUDE_EXE]), [{ pid: 201, startedAt: STARTED_AT }]],
  ['node.exe running the npm package is kept', windowsRows([NPM_NODE]), [{ pid: 202, startedAt: STARTED_AT }]],
  [
    'one bare object, as an older PowerShell prints one row',
    JSON.stringify({ ...CLAUDE_EXE, Start: START }),
    [{ pid: 201, startedAt: STARTED_AT }],
  ],
  [
    'a versioned binary is kept, and one whose arguments name a Desktop folder too',
    windowsRows([
      { ...CLAUDE_EXE, ProcessId: 204, Name: '2.1.346' },
      { ...CLAUDE_EXE, ProcessId: 205, CommandLine: `claude.exe --add-dir "${DESKTOP_SQUIRREL}"` },
    ]),
    [
      { pid: 204, startedAt: STARTED_AT },
      { pid: 205, startedAt: STARTED_AT },
    ],
  ],
  ['other node.exe is skipped', windowsRows([OTHER_NODE]), []],
  [
    'the Desktop app, a claude.exe too, is skipped in both its install folders',
    windowsRows([
      { ...CLAUDE_EXE, ExecutablePath: DESKTOP_MSIX },
      { ...CLAUDE_EXE, ExecutablePath: null, CommandLine: `"${DESKTOP_SQUIRREL}" --type=renderer` },
    ]),
    [],
  ],
  [
    "another user's processes, or ones whose owner cannot be read, are skipped",
    windowsRows([
      { ...CLAUDE_EXE, Owner: 'HOST\\b' },
      { ...NPM_NODE, Owner: null },
    ]),
    [],
  ],
  ['empty output has no processes', '', []],
  ['invalid JSON makes the listing unreadable', '{not json', undefined],
  ['claude.exe with no start time makes the listing unreadable', JSON.stringify([CLAUDE_EXE]), undefined],
  [
    'claude.exe with a start time that is not a date makes the listing unreadable',
    JSON.stringify([{ ...CLAUDE_EXE, Start: 'not a date' }]),
    undefined,
  ],
]

for (const [name, stdout, expected] of WINDOWS_ROWS) {
  test(`windows listing: ${name}`, () => {
    assert.deepStrictEqual(parseWindowsProcesses(stdout, OWNER), expected)
  })
}

// A pid that no record file names: the listing adds it, as it would a Claude Code process with no record.
// Above every pid the fixtures write a record for, so it never equals one.
const RECORDLESS_PID = Math.max(process.pid, DEAD_PID) + 1
const recordless = startedAt => [{ pid: RECORDLESS_PID, startedAt }]

const LISTED_PROCESSES = [
  ['a recordless process started before the transcript keeps the folder', recordless(msAgo(6)), true],
  ['a recordless process started after the transcript does not keep it', recordless(msAgo(1)), false],
  ['a listing that cannot be read, judged from the records alone', undefined, false],
]

for (const [name, processes, isKept] of LISTED_PROCESSES) {
  test(`a closed idle folder with ${name}`, t => {
    const fx = fixture(t)
    const dir = path.join(fx.root, 'proj', CLOSED)
    writeSession(dir, 5)
    writeTranscript(fx, CLOSED, 5)
    const host = {
      env: { CLAUDE_CODE_TMPDIR: fx.base },
      tmpdir: os.tmpdir(),
      uid: process.getuid?.(),
      listProcesses: () => processes,
    }
    const result = sweepOnce('clean', OWN, fx.sessions, IDLE_DAYS, host, Date.now())
    assert.strictEqual(result.freedBytes, isKept ? 0 : SESSION_BYTES)
    assert.strictEqual(fs.existsSync(dir), isKept)
  })
}

test('a clean logs each removed folder before and after the removal, with its session, size and largest files', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  sweep(fx, 'clean')
  const lines = fs.readFileSync(path.join(fx.base, LOG), 'utf8').trim().split(/\r?\n/)
  assert.strictEqual(lines.length, 2)
  assert.strictEqual(JSON.parse(lines[0]).event, 'deleting')
  const entry = JSON.parse(lines[1])
  assert.strictEqual(entry.result, 'deleted')
  assert.strictEqual(entry.session, CLOSED)
  assert.strictEqual(entry.project, 'my-project')
  assert.strictEqual(entry.bytes, SESSION_BYTES)
  assert.ok(Math.abs(Date.parse(entry.lastWrite) - msAgo(5)) < 60 * 1000)
  assert.deepStrictEqual(entry.largest, [
    { path: 'chat.jsonl', bytes: 60 },
    { path: 'sub/tool.txt', bytes: 10 },
  ])
})

test('a measure lists the idle closed folder as pending, not the live ones, and deletes nothing', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  writeSession(path.join(fx.root, 'proj', LIVE), 5)
  writeTranscript(fx, LIVE, 5)
  liveRecord(fx, LIVE)
  const before = listing(fx.root)
  sweep(fx, 'measure')
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.strictEqual(pending.idleDays, IDLE_DAYS)
  assert.strictEqual(pending.complete, true)
  assert.deepStrictEqual(pending.folders.map(folder => folder.session), [CLOSED])
  assert.strictEqual(pending.folders[0].project, 'my-project')
  assert.strictEqual(pending.folders[0].bytes, SESSION_BYTES)
  assert.deepStrictEqual(pending.folders[0].largest, [
    { path: 'chat.jsonl', bytes: 60 },
    { path: 'sub/tool.txt', bytes: 10 },
  ])
  assert.deepStrictEqual(listing(fx.root), before)
})

test('a clean whose log is a link deletes nothing and reports the idle folder as still freeable', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  const log = path.join(fx.base, LOG)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(log, '')
  const elsewhere = path.join(fx.base, 'elsewhere.jsonl')
  fs.renameSync(log, elsewhere)
  fs.symlinkSync(elsewhere, log, 'file')
  const result = sweep(fx, 'clean')
  assert.strictEqual(result.freedBytes, 0)
  assert.strictEqual(result.freeableBytes, SESSION_BYTES)
  assert.strictEqual(fs.existsSync(dir), true)
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.strictEqual(pending.complete, false)
  assert.deepStrictEqual(pending.folders.map(folder => folder.session), [CLOSED])
})

test('a removal whose intent line cannot be logged deletes nothing and keeps the folder freeable', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  const log = path.join(fx.base, LOG)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(log, 'x'.repeat(MAX_LOG_BYTES + 1))
  // The log is moved aside before a line is appended to it, so a folder in the way of that move stops
  // the intent line while the log can still be appended to.
  fs.mkdirSync(path.join(fx.base, ROTATED))
  const result = sweep(fx, 'clean')
  assert.strictEqual(result.freedBytes, 0)
  assert.strictEqual(result.freeableBytes, SESSION_BYTES)
  assert.strictEqual(fs.existsSync(dir), true)
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.strictEqual(pending.complete, false)
  assert.deepStrictEqual(pending.folders.map(folder => folder.session), [CLOSED])
})

test('a removal whose result line cannot be logged keeps the idle folders after it freeable', t => {
  const fx = fixture(t)
  const second = '33333333-4444-4555-8666-777777777777'
  const first = path.join(fx.root, 'proj', CLOSED)
  const next = path.join(fx.root, 'proj', second)
  writeSession(first, 5)
  writeSession(next, 5)
  // The first removal runs, then a folder takes the log's place, so its result line cannot be written.
  const realRmSync = fs.rmSync
  fs.rmSync = (...args) => {
    realRmSync(...args)
    const log = path.join(fx.base, LOG)
    fs.unlinkSync(log)
    fs.mkdirSync(log)
  }
  let result
  try {
    result = cleanFolders({
      closed: [
        { dir: first, id: CLOSED, transcriptMtime: msAgo(5) },
        { dir: next, id: second, transcriptMtime: msAgo(5) },
      ],
      sessionsDir: fx.sessions,
      sessionId: OWN,
      cutoff: msAgo(IDLE_DAYS),
      processes: [],
      idleDays: IDLE_DAYS,
    })
  } finally {
    fs.rmSync = realRmSync
  }
  assert.deepStrictEqual(result, { freedBytes: SESSION_BYTES, leftBytes: SESSION_BYTES })
  assert.strictEqual(fs.existsSync(next), true)
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.strictEqual(pending.complete, false)
  assert.deepStrictEqual(pending.folders.map(folder => folder.session), [second])
})

// Makes fs.rmSync delete the chat file of the folder, then fail as a file locked by another program
// does, so the rest of the folder stays. With `keptDays`, the folder's own mtime is then set that many
// days back, as when nothing was written into it. Returns the function that puts the real rmSync back.
function failRemovalPartway(dir, keptDays) {
  const realRmSync = fs.rmSync
  fs.rmSync = () => {
    fs.unlinkSync(path.join(dir, 'chat.jsonl'))
    if (keptDays !== undefined) {
      const at = (Date.now() - keptDays * DAY_MS) / 1000
      fs.utimesSync(dir, at, at)
    }
    throw Object.assign(new Error('the folder is in use'), { code: 'EBUSY' })
  }
  return () => {
    fs.rmSync = realRmSync
  }
}

// Runs a clean of the closed folder CLOSED, whose transcript is 5 days old, with the removal failing.
function cleanPartway(fx, dir, keptDays) {
  const restore = failRemovalPartway(dir, keptDays)
  try {
    return cleanFolders({
      closed: [{ dir, id: CLOSED, transcriptMtime: msAgo(5) }],
      sessionsDir: fx.sessions,
      sessionId: OWN,
      cutoff: msAgo(IDLE_DAYS),
      processes: [],
      idleDays: IDLE_DAYS,
    })
  } finally {
    restore()
  }
}

test('a removal that fails part way logs partial, with the bytes still in the folder', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  const result = cleanPartway(fx, dir)
  assert.deepStrictEqual(result, { freedBytes: 60, leftBytes: 10 })
  const lines = fs.readFileSync(path.join(fx.base, LOG), 'utf8').trim().split(/\r?\n/)
  const [intent, outcome] = lines.map(line => JSON.parse(line))
  assert.strictEqual(intent.event, 'deleting')
  assert.strictEqual(intent.bytes, SESSION_BYTES)
  assert.strictEqual(outcome.result, 'partial')
  assert.strictEqual(outcome.bytes, 10)
  assert.deepStrictEqual(outcome.largest, [{ path: 'sub/tool.txt', bytes: 10 }])
  // The removal wrote into the folder, so its newest write is now and the next clean skips it.
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.deepStrictEqual(pending.folders, [])
  assert.strictEqual(pending.complete, true)
})

test('a folder left part way whose newest write is before the cutoff is listed as pending', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  const result = cleanPartway(fx, dir, 5)
  assert.deepStrictEqual(result, { freedBytes: 60, leftBytes: 10 })
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  const listed = pending.folders.map(folder => [folder.session, folder.bytes])
  assert.deepStrictEqual(listed, [[CLOSED, 10]])
  assert.strictEqual(pending.complete, true)
})

test('a removal that fails and leaves a folder it cannot read logs it as left, whole', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  const realRmSync = fs.rmSync
  const realReaddirSync = fs.readdirSync
  fs.rmSync = () => {
    fs.readdirSync = (target, ...rest) => {
      if (target === dir) throw Object.assign(new Error('access denied'), { code: 'EACCES' })
      return realReaddirSync(target, ...rest)
    }
    throw Object.assign(new Error('access denied'), { code: 'EPERM' })
  }
  let result
  try {
    result = cleanFolders({
      closed: [{ dir, transcriptMtime: msAgo(5) }],
      sessionsDir: fx.sessions,
      sessionId: OWN,
      cutoff: msAgo(IDLE_DAYS),
      processes: [],
      idleDays: IDLE_DAYS,
    })
  } finally {
    fs.rmSync = realRmSync
    fs.readdirSync = realReaddirSync
  }
  assert.deepStrictEqual(result, { freedBytes: 0, leftBytes: SESSION_BYTES })
  const lines = fs.readFileSync(path.join(fx.base, LOG), 'utf8').trim().split(/\r?\n/)
  assert.strictEqual(JSON.parse(lines[1]).result, 'left')
  assert.strictEqual(JSON.parse(lines[1]).bytes, SESSION_BYTES)
  // Its rescan cannot be read, so the next clean would not remove it and it is not pending.
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.deepStrictEqual(pending.folders, [])
})

test('a measure that reads unsure writes the pending list as incomplete, with no folders', t => {
  const fx = fixture(t)
  const dir = path.join(fx.root, 'proj', CLOSED)
  writeSession(dir, 5)
  writeTranscript(fx, CLOSED, 5)
  // The test runner's own pid is alive, so its unreadable record makes the live read unsure.
  writeRecord(fx, process.pid, 'not a session record')
  sweep(fx, 'measure')
  const pending = JSON.parse(fs.readFileSync(path.join(fx.base, PENDING), 'utf8'))
  assert.strictEqual(pending.complete, false)
  assert.deepStrictEqual(pending.folders, [])
})

test('a log past its maximum size is moved to deleted.1.jsonl, replacing the older copy, and a new log starts', t => {
  const fx = fixture(t)
  const log = path.join(fx.base, LOG)
  const rotated = path.join(fx.base, ROTATED)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(rotated, 'an older rotation\n')
  const pad = 'x'.repeat(80)
  const oldLines = Array.from({ length: 20000 }, (_, n) => JSON.stringify({ n, pad }))
  const oldText = `${oldLines.join('\n')}\n`
  fs.writeFileSync(log, oldText)
  assert.ok(fs.statSync(log).size > MAX_LOG_BYTES)
  appendLog(fx.base, { result: 'deleted' }, Date.now())
  assert.strictEqual(fs.readFileSync(rotated, 'utf8'), oldText)
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepStrictEqual(lines.map(line => line.result), ['deleted'])
})

test('a log under its maximum size is appended to, not moved aside', t => {
  const fx = fixture(t)
  const log = path.join(fx.base, LOG)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(log, 'kept\n')
  appendLog(fx.base, { result: 'deleted' }, Date.now())
  assert.strictEqual(fs.existsSync(path.join(fx.base, ROTATED)), false)
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n')
  assert.strictEqual(lines[0], 'kept')
  assert.strictEqual(JSON.parse(lines[1]).result, 'deleted')
})

// Writes a log one byte past its maximum size, ending in a line break, and returns the log's path.
function writeOversizedLog(fx) {
  const log = path.join(fx.base, LOG)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  fs.writeFileSync(log, `${'x'.repeat(MAX_LOG_BYTES)}\n`)
  return log
}

test('a log past its maximum with a fresh rotation lock is not moved aside, but gets the line', t => {
  const fx = fixture(t)
  const log = writeOversizedLog(fx)
  const lock = path.join(fx.base, LOCK)
  fs.writeFileSync(lock, '')
  appendLog(fx.base, { result: 'deleted' }, Date.now())
  assert.strictEqual(fs.existsSync(path.join(fx.base, ROTATED)), false)
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n')
  assert.strictEqual(JSON.parse(lines[lines.length - 1]).result, 'deleted')
  assert.strictEqual(fs.existsSync(lock), true)
})

test('a stale rotation lock is removed, and the log is not moved aside on that run', t => {
  const fx = fixture(t)
  writeOversizedLog(fx)
  const lock = path.join(fx.base, LOCK)
  fs.writeFileSync(lock, '')
  const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000)
  fs.utimesSync(lock, twoMinutesAgo, twoMinutesAgo)
  appendLog(fx.base, { result: 'deleted' }, Date.now())
  assert.strictEqual(fs.existsSync(lock), false)
  assert.strictEqual(fs.existsSync(path.join(fx.base, ROTATED)), false)
})

test('two appends past the maximum move only the first log aside', t => {
  const fx = fixture(t)
  const log = writeOversizedLog(fx)
  const oldText = fs.readFileSync(log, 'utf8')
  appendLog(fx.base, { result: 'deleted' }, Date.now())
  appendLog(fx.base, { result: 'left' }, Date.now())
  assert.strictEqual(fs.readFileSync(path.join(fx.base, ROTATED), 'utf8'), oldText)
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepStrictEqual(lines.map(line => line.result), ['deleted', 'left'])
})

test('a pending list whose rename fails returns false and leaves no temp file behind', t => {
  const fx = fixture(t)
  const realRenameSync = fs.renameSync
  fs.renameSync = () => {
    fs.renameSync = realRenameSync
    throw Object.assign(new Error('the file is in use'), { code: 'EBUSY' })
  }
  let written
  try {
    written = writePending(fx.base, [], Date.now(), IDLE_DAYS, true)
  } finally {
    fs.renameSync = realRenameSync
  }
  assert.strictEqual(written, false)
  const folder = path.dirname(path.join(fx.base, PENDING))
  assert.deepStrictEqual(fs.readdirSync(folder).filter(name => name.endsWith('.tmp')), [])
})
