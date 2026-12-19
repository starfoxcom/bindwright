// Records of the temp-sweep mod, under its data folder in the config folder: the log of every folder a
// clean removed or left (deleted.jsonl), and the list of idle folders the next clean would remove
// (pending.json). Both are written by the host-side sweep and never read back by the sandbox.
'use strict'

const fs = require('fs')
const path = require('path')

const LOG = path.join('mods-data', 'temp-sweep', 'deleted.jsonl')
const PENDING = path.join('mods-data', 'temp-sweep', 'pending.json')
const MAX_LOG_BYTES = 1024 * 1024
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

// Writes the text to a temp file beside the target, then renames it over the target.
function replaceFile(file, text) {
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, text)
  fs.renameSync(temp, file)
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

// The newest whole lines of the text that fit in half the log's maximum size, in their original order.
function newestLines(text) {
  const budget = MAX_LOG_BYTES / 2
  const kept = []
  let bytes = 0
  const lines = text.split('\n').filter(line => line !== '')
  for (let i = lines.length - 1; i >= 0; i--) {
    bytes += Buffer.byteLength(lines[i]) + 1
    if (bytes > budget) break
    kept.push(lines[i])
  }
  return kept.reverse().map(line => `${line}\n`).join('')
}

// Keeps the log below its maximum size by dropping its oldest lines when it grows past it.
function trimLog(file) {
  if (fs.statSync(file).size <= MAX_LOG_BYTES) return
  replaceFile(file, newestLines(fs.readFileSync(file, 'utf8')))
}

// Appends one entry to the log, stamped with `now` (epoch ms). Throws when the log is a link or cannot be
// written.
function appendLog(configDir, line, now) {
  const file = path.join(configDir, LOG)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (isSymbolicLink(file)) throw new Error('the temp-sweep log is a link')
  if (fs.existsSync(file)) trimLog(file)
  fs.appendFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString(), ...line })}\n`)
}

// Replaces the pending list with the given folders. Returns false, and writes nothing, when the list is a
// link or cannot be written.
function writePending(configDir, entries, now, idleDays) {
  try {
    const file = path.join(configDir, PENDING)
    if (isSymbolicLink(file)) return false
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const pending = { at: new Date(now).toISOString(), idleDays, folders: entries }
    replaceFile(file, `${JSON.stringify(pending, null, 2)}\n`)
    return true
  } catch {
    return false
  }
}

module.exports = {
  LOG,
  PENDING,
  MAX_LOG_BYTES,
  LARGEST,
  keepLargest,
  describe,
  canLog,
  appendLog,
  writePending,
}
