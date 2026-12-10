// Host-side sweep for the temp-sweep mod. The mod's sandbox can neither delete files nor make
// folders, so the measure and the clean run here, started by the mod through $.process.run.
//   node sweep.cjs <measure|clean> <sessionId> <sessionsDir> <idleDays>
// Prints one JSON line: { root, totalBytes, freeableBytes, freedBytes }. A measure deletes nothing.
// A clean reports the bytes still freeable after it, and totalBytes after the bytes it freed.
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHORT_ID = /^[0-9]{12}$/
const SHORT_DIR = 's'
// Claude Code's own folder of Bash edit diffs: it holds no session folder, so it is never walked.
const SKIPPED_DIRS = new Set(['bash-edit-diff'])
const MODES = new Set(['measure', 'clean'])
const DAY_MS = 24 * 60 * 60 * 1000
const TEN_TO_TWELVE = 10n ** 12n
const NOTHING = { root: null, totalBytes: 0, freeableBytes: 0, freedBytes: 0 }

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

function keepNewest(map, key, mtime) {
  map.set(key, Math.max(map.get(key) ?? 0, mtime))
}

// The newest mtime of each transcript in the config folder's projects folder, by session id and by short
// name. Only stat calls: no transcript is read. Undefined when the projects folder, a project folder or a
// transcript cannot be read, since a transcript missed could be the newer copy, which leaves nothing
// deletable.
function transcriptIndex(sessionsDir) {
  const projectsDir = path.join(path.dirname(sessionsDir), 'projects')
  const projects = entriesOf(projectsDir)
  if (!projects) return undefined
  const index = { byId: new Map(), byShort: new Map() }
  for (const project of projects.filter(entry => entry.isDirectory())) {
    const projectDir = path.join(projectsDir, project.name)
    const files = entriesOf(projectDir)
    if (!files) return undefined
    for (const file of files) {
      const match = /^(.+)\.jsonl$/.exec(file.name)
      if (!match || !file.isFile()) continue
      const mtime = mtimeOf(path.join(projectDir, file.name))
      if (mtime === undefined) return undefined
      keepNewest(index.byId, match[1], mtime)
      keepNewest(index.byShort, shortName(match[1]), mtime)
    }
  }
  return index
}

// The newest transcript mtime of the session a folder belongs to; undefined when none is in the index.
function transcriptMtime(folder, transcripts) {
  return folder.id !== undefined ? transcripts.byId.get(folder.id) : transcripts.byShort.get(folder.short)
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

// The sessions running now, from the records in sessionsDir, and the oldest start among their processes
// (epoch ms). isUnsure is set when a record that belongs to a live process has no usable session id or
// start time, when no live process has a record (the one running this sweep has none, so the records are
// incomplete), or when the directory cannot be read: then no folder may be judged closed, so nothing is
// deleted.
function readLive(sessionsDir, sessionId) {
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
  return { ids, names: liveNames(ids), oldestStart, isUnsure: oldestStart === Infinity }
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
// a folder with one is never deleted.
function scanTree(target) {
  const scan = { bytes: 0, newest: 0 }
  walk(target, scan)
  return scan
}

function walk(target, scan) {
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

// The folders that may go: no running session holds them, their session's transcript in this config
// folder is idle and older than every running process, and nothing in them is newer than idleDays.
function deletableFolders(folders, live, idleDays, now, transcripts) {
  if (!transcripts) return []
  const cutoff = now - idleDays * DAY_MS
  return folders
    .filter(folder => !isLive(folder, live))
    .map(folder => ({ ...folder, transcriptMtime: transcriptMtime(folder, transcripts) }))
    .filter(folder => folder.transcriptMtime !== undefined && folder.transcriptMtime < cutoff)
    .filter(folder => isBeforeLiveStart(folder, live))
    .map(folder => ({ ...folder, ...scanTree(folder.dir) }))
    .filter(folder => folder.newest < cutoff)
}

function removeFolder(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
    return true
  } catch {
    return false
  }
}

// Removes each folder still closed when its turn comes. The live set is read again before each
// delete, so a session resumed or a process started meanwhile keeps its folder, and an unsure read
// stops the run.
function cleanFolders(deletable, sessionsDir, sessionId) {
  let freedBytes = 0
  let leftBytes = 0
  for (const folder of deletable) {
    const live = readLive(sessionsDir, sessionId)
    if (live.isUnsure) return { freedBytes, leftBytes: 0 }
    if (isLive(folder, live) || !isBeforeLiveStart(folder, live)) continue
    if (removeFolder(folder.dir)) freedBytes += folder.bytes
    else leftBytes += folder.bytes
  }
  return { freedBytes, leftBytes }
}

const sum = folders => folders.reduce((total, folder) => total + folder.bytes, 0)

// One measure or clean of the temp root that holds this session's folder. `host` holds the environment,
// the OS temp folder and the user id the root names are built from.
function sweepOnce(mode, sessionId, sessionsDir, idleDays, host, now) {
  const found = locate(rootCandidates(host.env, host.tmpdir, host.uid), sessionId, host.uid)
  if (!found) return NOTHING
  const totalBytes = scanTree(found.root).bytes
  const live = readLive(sessionsDir, sessionId)
  const transcripts = transcriptIndex(sessionsDir)
  const deletable = live.isUnsure ? [] : deletableFolders(found.folders, live, idleDays, now, transcripts)
  if (mode === 'measure') {
    const freeableBytes = live.isUnsure ? 0 : sum(deletable)
    return { root: found.root, totalBytes, freeableBytes, freedBytes: 0 }
  }
  const { freedBytes, leftBytes } = cleanFolders(deletable, sessionsDir, sessionId)
  const totalAfter = totalBytes - freedBytes
  return { root: found.root, totalBytes: totalAfter, freeableBytes: leftBytes, freedBytes }
}

module.exports = {
  shortName,
  rootCandidates,
  sessionFolders,
  locate,
  readLive,
  scanTree,
  deletableFolders,
  cleanFolders,
  sweepOnce,
}

const USAGE = 'usage: node sweep.cjs <measure|clean> <sessionId> <sessionsDir> <idleDays>\n'

if (require.main === module) {
  const [mode, sessionId, sessionsDir, idleDays] = process.argv.slice(2)
  if (!MODES.has(mode) || !sessionId || !sessionsDir || !Number.isFinite(Number(idleDays))) {
    process.stderr.write(USAGE)
    process.exit(2)
  }
  const days = Number(idleDays)
  const host = { env: process.env, tmpdir: os.tmpdir(), uid: process.getuid?.() }
  const result = sweepOnce(mode, sessionId, sessionsDir, days, host, Date.now())
  process.stdout.write(`${JSON.stringify(result)}\n`)
}
