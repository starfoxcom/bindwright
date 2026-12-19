// Host-side sweep for the temp-sweep mod. The mod's sandbox can neither delete files nor make
// folders, so the measure and the clean run here, started by the mod through $.process.run.
//   node sweep.cjs <measure|clean> <sessionId> <sessionsDir> <idleDays>
// Prints one JSON line: { root, totalBytes, freeableBytes, freedBytes }. A measure deletes nothing.
// A clean deletes folder by folder and reports the bytes still freeable after it, and totalBytes after
// the bytes it freed. A run past its time budget stops walking and exits 3 with no line, a clean
// keeping what it already deleted.
// A clean logs each folder before and after it removes it, to mods-data/temp-sweep/deleted.jsonl (record.cjs).
// A measure and a clean write the idle folders still to go to mods-data/temp-sweep/pending.json, marked
// complete only when no idle folder was left out of it.
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { listClaudeProcesses: listProcesses } = require('./processes.cjs')
const { LARGEST, appendLog, canLog, describe, keepLargest, writePending } = require('./record.cjs')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHORT_ID = /^[0-9]{12}$/
const SHORT_DIR = 's'
// Claude Code's own folder of Bash edit diffs: it holds no session folder, so it is never walked.
const SKIPPED_DIRS = new Set(['bash-edit-diff'])
const MODES = new Set(['measure', 'clean'])
const DAY_MS = 24 * 60 * 60 * 1000
const TEN_TO_TWELVE = 10n ** 12n
const NOTHING = { root: null, totalBytes: 0, freeableBytes: 0, freedBytes: 0 }
// Under the mod's 300 s run timeout, so the script ends its own run instead of outliving it.
const BUDGET_MS = 240 * 1000
const OUT_OF_TIME_EXIT = 3
const JOURNAL = path.join('mods-data', 'temp-sweep', 'sessions.txt')

class OutOfTime extends Error {}

// The name Claude Code gives a session's folder under `s/`: the first 8 bytes of SHA-256 of the
// session id, read as an unsigned big-endian integer, modulo 10^12, zero-padded to 12 digits.
function shortName(sessionId) {
  const digest = crypto.createHash('sha256').update(sessionId).digest()
  return (digest.readBigUInt64BE(0) % TEN_TO_TWELVE).toString().padStart(12, '0')
}

// The candidate temp roots in order. Under each base, `claude-<uid>` comes before `claude`. The bases are
// CLAUDE_CODE_TMPDIR, the OS temp folder and, when a uid is given (Linux and macOS), /tmp and /private/tmp.
function rootCandidates(env, tmpdir, uid) {
  const bases = [tmpdir]
  if (env.CLAUDE_CODE_TMPDIR) bases.unshift(env.CLAUDE_CODE_TMPDIR)
  if (uid !== undefined) bases.push('/tmp', '/private/tmp')
  const names = uid === undefined ? ['claude'] : [`claude-${uid}`, 'claude']
  const found = bases.flatMap(base => names.map(name => path.join(base, name)))
  return [...new Set(found.map(dir => path.resolve(dir)))]
}

// Real directories only: a link or junction is never entered, so nothing outside a root is reached.
function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
  } catch {
    return []
  }
}

// Every folder the sweep may own, by layout: `<root>/<dir>/<uuid>` names its session by id, and
// `<root>/s/<12 digits>` by its short name. Anything else under the root is not listed.
function sessionFolders(root) {
  const folders = []
  for (const top of listDirs(root)) {
    if (SKIPPED_DIRS.has(top.name)) continue
    for (const child of listDirs(path.join(root, top.name))) {
      const dir = path.join(root, top.name, child.name)
      if (top.name === SHORT_DIR) {
        if (SHORT_ID.test(child.name)) folders.push({ dir, short: child.name })
      } else if (UUID.test(child.name)) {
        folders.push({ dir, id: child.name })
      }
    }
  }
  return folders
}

// Whether a candidate root may be used: a real directory, never a link, and on Linux and macOS owned by
// this user, since a root another user made in a shared /tmp could lead anywhere.
function isOwnRoot(root, uid) {
  try {
    const stat = fs.lstatSync(root)
    return stat.isDirectory() && (uid === undefined || stat.uid === uid)
  } catch {
    return false
  }
}

// The first candidate root of this user holding this session's own folder, with that root's folders;
// null when none does, which means the layout is unknown and nothing may be touched.
function locate(candidates, sessionId, uid) {
  const own = shortName(sessionId)
  for (const root of candidates.filter(candidate => isOwnRoot(candidate, uid))) {
    const folders = sessionFolders(root)
    if (folders.some(f => f.id === sessionId || f.short === own)) return { root, folders }
  }
  return null
}

// The entries of a folder, or undefined when it cannot be read.
function entriesOf(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return undefined
  }
}

function mtimeOf(file) {
  try {
    return fs.lstatSync(file).mtimeMs
  } catch {
    return undefined
  }
}

function isLinkOrMissing(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink()
  } catch {
    return true
  }
}

// Stores the mtime of a transcript under its key when it is the newest seen, with its project.
function keepNewest(mtimes, projects, key, mtime, project) {
  if (mtime < (mtimes.get(key) ?? -Infinity)) return
  mtimes.set(key, mtime)
  projects.set(key, project)
}

// The newest mtime of each transcript in the config folder's projects folder, by session id and by short
// name. Only stat calls: no transcript is read. Undefined when the projects folder, a project folder or a
// transcript cannot be read or is a link, which leaves nothing deletable: a transcript missed could be the
// newer copy, and a linked projects folder is shared with another config folder whose running sessions
// this one cannot see.
function transcriptIndex(sessionsDir) {
  const projectsDir = path.join(path.dirname(sessionsDir), 'projects')
  if (isLinkOrMissing(projectsDir)) return undefined
  const projects = entriesOf(projectsDir)
  if (!projects) return undefined
  const index = {
    byId: new Map(),
    byShort: new Map(),
    projectById: new Map(),
    projectByShort: new Map(),
  }
  if (projects.some(entry => entry.isSymbolicLink())) return undefined
  for (const project of projects.filter(entry => entry.isDirectory())) {
    const projectDir = path.join(projectsDir, project.name)
    const files = entriesOf(projectDir)
    if (!files) return undefined
    for (const file of files) {
      const match = /^(.+)\.jsonl$/.exec(file.name)
      if (match && file.isSymbolicLink()) return undefined
      if (!match || !file.isFile()) continue
      const mtime = mtimeOf(path.join(projectDir, file.name))
      if (mtime === undefined) return undefined
      keepNewest(index.byId, index.projectById, match[1], mtime, project.name)
      keepNewest(index.byShort, index.projectByShort, shortName(match[1]), mtime, project.name)
    }
  }
  return index
}

// The sessions this config folder ran, from the journal in the mod's own data folder: each run adds the
// session it runs for. No other config folder writes it, while a transcript or a history line can come
// from one through a shared projects folder or history. Undefined when the journal cannot be read or
// written or is a link, which leaves nothing deletable.
function journalSessions(sessionsDir, sessionId) {
  const file = path.join(path.dirname(sessionsDir), JOURNAL)
  try {
    let text = ''
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink()) return undefined
      text = fs.readFileSync(file, 'utf8')
    }
    const ids = new Set(text.split(/\r?\n/).filter(line => UUID.test(line)))
    if (UUID.test(sessionId) && !ids.has(sessionId)) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(file, `${sessionId}\n`)
      ids.add(sessionId)
    }
    return { ids, names: liveNames(ids) }
  } catch {
    return undefined
  }
}

// The entry a folder's session has in a transcript map: by session id, or by short name in s/.
function entryOf(folder, byId, byShort) {
  return folder.id !== undefined ? byId.get(folder.id) : byShort.get(folder.short)
}

// The parsed session record in a file, or undefined when it cannot be read as JSON.
function readRecord(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))
  } catch {
    return undefined
  }
}

// `process.kill` with signal 0 only tests for the process: EPERM means it exists under another user.
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

// The sessions running now, from the records in sessionsDir, and the oldest start among them and the
// listed Claude Code processes (epoch ms). A listed process with no record file counts too, since it may
// hold a session no record names; an undefined listing adds nothing. isUnsure is set when a live record is
// unusable, no live process has a record, or the directory cannot be read: then nothing may be judged closed.
function readLive(sessionsDir, sessionId, processes) {
  const ids = new Set([sessionId])
  let oldestStart = Infinity
  let names
  try {
    names = fs.readdirSync(sessionsDir)
  } catch {
    return { ids, names: new Set([shortName(sessionId)]), oldestStart, isUnsure: true }
  }
  for (const name of names) {
    const match = /^([0-9]+)\.json$/.exec(name)
    if (!match) continue
    const pid = Number(match[1])
    if (!pidAlive(pid)) continue
    const record = readRecord(path.join(sessionsDir, name))
    if (typeof record?.sessionId !== 'string' || !Number.isFinite(record.startedAt)) {
      return { ids, names: liveNames(ids), oldestStart, isUnsure: true }
    }
    ids.add(record.sessionId)
    oldestStart = Math.min(oldestStart, record.startedAt)
  }
  const isUnsure = oldestStart === Infinity
  for (const listed of processes ?? []) {
    if (!names.includes(`${listed.pid}.json`)) oldestStart = Math.min(oldestStart, listed.startedAt)
  }
  return { ids, names: liveNames(ids), oldestStart, isUnsure }
}

function liveNames(ids) {
  return new Set([...ids].map(shortName))
}

// Whether the folder belongs to a session that is running. A short name stands for a session, so it
// is live when some live session's short name is the same.
function isLive(folder, live) {
  if (folder.id !== undefined) return live.ids.has(folder.id)
  return live.names.has(folder.short)
}

// Bytes and the newest mtime of everything under a path, without following links: a link counts as
// its own size. An entry that cannot be read is skipped for size and marks its tree as recent, so
// a folder with one is never deleted. With `withLargest`, also the largest files, by path under the
// target. Throws OutOfTime once the deadline (epoch ms) has passed.
function scanTree(target, { deadline = Infinity, withLargest = false } = {}) {
  const scan = { bytes: 0, newest: 0, largest: [], withLargest, root: target, deadline }
  walk(target, scan)
  return { bytes: scan.bytes, newest: scan.newest, largest: scan.largest }
}

// The path of a file under the scanned root, with forward slashes.
function relativePath(root, file) {
  return path.relative(root, file).split(path.sep).join('/')
}

// Whether a file of this size belongs in the largest list: the list has room, or the file beats its smallest entry.
function entersLargest(list, bytes) {
  return list.length < LARGEST || bytes > list[list.length - 1].bytes
}

function walk(target, scan) {
  if (Date.now() > scan.deadline) throw new OutOfTime()
  let stat
  try {
    stat = fs.lstatSync(target)
  } catch {
    scan.newest = Infinity
    return
  }
  scan.newest = Math.max(scan.newest, stat.mtimeMs)
  if (!stat.isDirectory()) {
    scan.bytes += stat.size
    if (scan.withLargest && entersLargest(scan.largest, stat.size)) {
      const entry = { path: relativePath(scan.root, target), bytes: stat.size }
      scan.largest = keepLargest(scan.largest, entry)
    }
    return
  }
  let names
  try {
    names = fs.readdirSync(target)
  } catch {
    scan.newest = Infinity
    return
  }
  for (const name of names) walk(path.join(target, name), scan)
}

// A running process can hold a session its record no longer names (after /clear), so a transcript is
// judged only when it was last written before every running process started.
function isBeforeLiveStart(folder, live) {
  return folder.transcriptMtime < live.oldestStart
}

// The folders of closed sessions this config folder ran: its journal names their session, no running
// session holds them, and their transcript here is older than the cutoff and than every running process.
// Their trees are not walked yet.
function closedFolders(folders, live, cutoff, own) {
  if (!own.transcripts || !own.journal) return []
  const transcripts = own.transcripts
  return folders
    .filter(folder => isLive(folder, own.journal))
    .filter(folder => !isLive(folder, live))
    .map(folder => ({
      ...folder,
      transcriptMtime: entryOf(folder, transcripts.byId, transcripts.byShort),
      project: entryOf(folder, transcripts.projectById, transcripts.projectByShort),
    }))
    .filter(folder => folder.transcriptMtime !== undefined && folder.transcriptMtime < cutoff)
    .filter(folder => isBeforeLiveStart(folder, live))
}

// The closed folders in which nothing is newer than the cutoff, with their bytes.
function idleFolders(closed, cutoff, deadline) {
  return closed
    .map(folder => ({ ...folder, ...scanTree(folder.dir, { deadline, withLargest: true }) }))
    .filter(folder => folder.newest < cutoff)
}

// Removes a folder and measures what is left in it. rmSync deletes what it can before it throws, so the
// rescan, not the scan taken before, says how much is still there. A leftover the rescan cannot fully
// read counts as the whole folder left, since its unread part has no size. Its `isReadable` is false,
// so it is not listed as pending: the next clean cannot judge it idle.
function removeFolder(dir, scan) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
  } catch {
    // The rescan below says what is left.
  }
  if (!fs.existsSync(dir)) return { bytes: 0, newest: scan.newest, largest: [], isGone: true }
  const left = scanTree(dir, { withLargest: true })
  const isReadable = left.newest !== Infinity
  return { ...(isReadable ? left : scan), isGone: false, isReadable }
}

// The result a removal logs: 'deleted' when the folder is gone, 'partial' when some bytes went, 'left'
// when none did.
function outcomeOf(scan, left) {
  if (left.isGone) return 'deleted'
  return left.bytes < scan.bytes ? 'partial' : 'left'
}

// Logs one line, returning false instead of throwing when the log cannot take it.
function tryLog(configDir, line) {
  try {
    appendLog(configDir, line, Date.now())
    return true
  } catch {
    return false
  }
}

// Removes a scanned folder and logs what is left of it. Returns false when that line cannot be
// written, which stops the run with the folder's removal already logged as its intent. A folder left
// goes to the pending list only when the next clean would remove it: its rescanned newest is before
// the cutoff.
function recordOutcome({ folder, scan, configDir, cutoff, run }) {
  const left = removeFolder(folder.dir, scan)
  const result = outcomeOf(scan, left)
  const shown = result === 'deleted' ? scan : left
  run.freedBytes += Math.max(0, scan.bytes - left.bytes)
  if (!left.isGone) {
    run.leftBytes += left.bytes
    if (left.isReadable && left.newest < cutoff) run.left.push(describe(folder, left))
  }
  return tryLog(configDir, { result, ...describe(folder, shown) })
}

// The report of a clean that deletes nothing more because the log cannot be written. The idle folders
// still there are freeable, so they go to the pending list, marked incomplete, and the row keeps its
// clean button.
function refusedClean({ closed, cutoff, deadline, configDir, idleDays }) {
  const idle = idleFolders(closed, cutoff, deadline)
  const entries = idle.map(folder => describe(folder, folder))
  writePending(configDir, entries, Date.now(), idleDays, false)
  return { freedBytes: 0, leftBytes: sum(idle) }
}

// Walks and removes each closed folder in turn, while it is still closed and idle, so a run cut short
// keeps what it freed. The records are read again before each one, so a session resumed or a process
// started meanwhile keeps its folder; an unsure read or the deadline stops the run. Each removal is logged
// before it, as its intent, and after it, as its outcome. The folders left go to the pending list, which
// is marked complete only when the run judged every closed folder. A run whose log cannot be written,
// before or after a removal, deletes nothing more and lists the idle folders still there as to go.
function cleanFolders({
  closed,
  sessionsDir,
  sessionId,
  cutoff,
  processes,
  idleDays,
  deadline = Infinity,
  isSure = true,
}) {
  const configDir = path.dirname(sessionsDir)
  const refusal = { closed, cutoff, deadline, configDir, idleDays }
  if (!canLog(configDir)) return refusedClean(refusal)
  const run = { freedBytes: 0, leftBytes: 0, left: [], complete: isSure, refused: false }
  try {
    for (const folder of closed) {
      const live = readLive(sessionsDir, sessionId, processes)
      if (live.isUnsure) {
        run.complete = false
        break
      }
      if (isLive(folder, live) || !isBeforeLiveStart(folder, live)) continue
      const scan = scanTree(folder.dir, { deadline, withLargest: true })
      if (scan.newest >= cutoff) continue
      const isLogged =
        tryLog(configDir, { event: 'deleting', ...describe(folder, scan) }) &&
        recordOutcome({ folder, scan, configDir, cutoff, run })
      if (!isLogged) {
        run.refused = true
        break
      }
    }
  } catch (err) {
    if (!(err instanceof OutOfTime)) throw err
    run.complete = false
  }
  if (run.refused) return { ...refusedClean(refusal), freedBytes: run.freedBytes }
  writePending(configDir, run.left, Date.now(), idleDays, run.complete)
  return { freedBytes: run.freedBytes, leftBytes: run.leftBytes }
}

const sum = folders => folders.reduce((total, folder) => total + folder.bytes, 0)

// Whether the closed folders were judged on a sure read: an unsure live read, or a transcript index or
// journal that could not be read, leaves some closed folders unseen.
function isSureRead(live, own) {
  return !live.isUnsure && own.transcripts !== undefined && own.journal !== undefined
}

// One measure or clean of the temp root that holds this session's folder. `host` holds the environment,
// the OS temp folder, the user id and `listProcesses`, the running Claude Code processes.
// Throws OutOfTime when a walk passes the time budget.
function sweepOnce(mode, sessionId, sessionsDir, idleDays, host, now) {
  const deadline = now + BUDGET_MS
  const journal = journalSessions(sessionsDir, sessionId)
  const found = locate(rootCandidates(host.env, host.tmpdir, host.uid), sessionId, host.uid)
  if (!found) return NOTHING
  const processes = host.listProcesses()
  const live = readLive(sessionsDir, sessionId, processes)
  const cutoff = now - idleDays * DAY_MS
  const own = { transcripts: transcriptIndex(sessionsDir), journal }
  const isSure = isSureRead(live, own)
  const closed = isSure ? closedFolders(found.folders, live, cutoff, own) : []
  const configDir = path.dirname(sessionsDir)
  if (mode === 'measure') {
    const idle = idleFolders(closed, cutoff, deadline)
    writePending(configDir, idle.map(folder => describe(folder, folder)), now, idleDays, isSure)
    const freeableBytes = sum(idle)
    const totalBytes = scanTree(found.root, { deadline }).bytes
    return { root: found.root, totalBytes, freeableBytes, freedBytes: 0 }
  }
  const cleaned = cleanFolders({ closed, sessionsDir, sessionId, cutoff, processes, idleDays, deadline, isSure })
  const totalBytes = scanTree(found.root, { deadline }).bytes
  return {
    root: found.root,
    totalBytes,
    freeableBytes: cleaned.leftBytes,
    freedBytes: cleaned.freedBytes,
  }
}

module.exports = {
  shortName,
  rootCandidates,
  sessionFolders,
  locate,
  readLive,
  scanTree,
  cleanFolders,
  OutOfTime,
  sweepOnce,
}

const USAGE = 'usage: node sweep.cjs <measure|clean|journal> <sessionId> <sessionsDir> <idleDays>\n'

if (require.main === module) {
  const [mode, sessionId, sessionsDir, idleDays] = process.argv.slice(2)
  // Only adds the session to the journal: exits 1 when the journal cannot be read, written or is a link.
  if (mode === 'journal' && sessionId && sessionsDir) {
    process.exit(journalSessions(sessionsDir, sessionId) ? 0 : 1)
  }
  if (!MODES.has(mode) || !sessionId || !sessionsDir || !Number.isFinite(Number(idleDays))) {
    process.stderr.write(USAGE)
    process.exit(2)
  }
  const days = Number(idleDays)
  const host = { env: process.env, tmpdir: os.tmpdir(), uid: process.getuid?.(), listProcesses }
  try {
    const result = sweepOnce(mode, sessionId, sessionsDir, days, host, Date.now())
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } catch (err) {
    if (!(err instanceof OutOfTime)) throw err
    process.stderr.write('out of time\n')
    process.exit(OUT_OF_TIME_EXIT)
  }
}
