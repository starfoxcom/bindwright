// Records of the temp-sweep mod, under its data folder in the config folder: the log of each folder a
// clean removes (deleted.jsonl, moved aside to deleted.1.jsonl once it passes MAX_LOG_BYTES), and the list
// of idle folders the next clean would remove (pending.json). Both are written by the host-side sweep and
// never read back by the sandbox. A removal writes an `event: 'deleting'` line before it and a `result`
// line after it.
'use strict'

const fs = require('fs')
const path = require('path')

const LOG = path.join('mods-data', 'temp-sweep', 'deleted.jsonl')
const ROTATED = path.join('mods-data', 'temp-sweep', 'deleted.1.jsonl')
const PENDING = path.join('mods-data', 'temp-sweep', 'pending.json')
const LOCK = path.join('mods-data', 'temp-sweep', 'deleted.lock')
const MAX_LOG_BYTES = 1024 * 1024
const LOCK_STALE_MS = 60 * 1000
const LARGEST = 5

// The largest entries, biggest first, at most LARGEST of them.
function keepLargest(list, entry) {
  return [...list, entry].sort((a, b) => b.bytes - a.bytes).slice(0, LARGEST)
}

// The record of one folder from its scan: where it is, which session and project it belongs to, its
// size, the newest write in it and its largest files.
function describe(folder, scan) {
  return {
    dir: folder.dir,
    session: folder.id ?? folder.short,
    project: folder.project ?? null,
    bytes: scan.bytes,
    lastWrite: Number.isFinite(scan.newest) ? new Date(scan.newest).toISOString() : null,
    largest: scan.largest,
  }
}

function isSymbolicLink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

// Writes the text to a temp file beside the target, then renames it over the target. A failed write
// or rename removes the temp file and rethrows.
function replaceFile(file, text) {
  const temp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(temp, text)
    fs.renameSync(temp, file)
  } catch (err) {
    try {
      fs.unlinkSync(temp)
    } catch {
      // The temp file stays when it cannot be removed.
    }
    throw err
  }
}

// Whether the log can be appended to: its folder is made, and the log is not a link.
function canLog(configDir) {
  try {
    const file = path.join(configDir, LOG)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (isSymbolicLink(file)) return false
    fs.appendFileSync(file, '')
    return true
  } catch {
    return false
  }
}

// Removes a rotation lock older than LOCK_STALE_MS, left by a killed sweep. A fresh lock stays.
function clearStaleLock(lock) {
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.unlinkSync(lock)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

// Moves the log aside once it is past its maximum size, replacing the copy moved aside before. The
// lock lets one sweep rotate at a time: the size is checked again under it, so a sweep that waited
// finds the new, small log. A sweep that finds the lock taken skips the rotation, and a later run
// rotates. A rename keeps any line another sweep appends meanwhile, in the moved file or in the new
// log.
function rotateLog(configDir) {
  const file = path.join(configDir, LOG)
  const lock = path.join(configDir, LOCK)
  try {
    fs.writeFileSync(lock, '', { flag: 'wx' })
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
    clearStaleLock(lock)
    return
  }
  try {
    if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, path.join(configDir, ROTATED))
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  } finally {
    fs.unlinkSync(lock)
  }
}

// Appends one entry to the log, stamped with `now` (epoch ms). Throws when the log is a link, cannot be
// moved aside or cannot be written.
function appendLog(configDir, line, now) {
  const file = path.join(configDir, LOG)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (isSymbolicLink(file)) throw new Error('the temp-sweep log is a link')
  rotateLog(configDir)
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString(), ...line })}\n`)
}

// Replaces the pending list with the given folders. `complete` is false when the list may leave out idle
// folders, as when the scan stopped early or read unsure. Returns false, and writes nothing, when the list
// is a link or cannot be written.
function writePending(configDir, entries, now, idleDays, complete) {
  try {
    const file = path.join(configDir, PENDING)
    if (isSymbolicLink(file)) return false
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const pending = { at: new Date(now).toISOString(), idleDays, complete, folders: entries }
    replaceFile(file, `${JSON.stringify(pending, null, 2)}\n`)
    return true
  } catch {
    return false
  }
}

module.exports = {
  LOG,
  ROTATED,
  PENDING,
  LOCK,
  MAX_LOG_BYTES,
  LARGEST,
  keepLargest,
  describe,
  canLog,
  appendLog,
  writePending,
}
