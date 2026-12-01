// Host-side reader of how far a session has grown (the mod's sandbox reads no file over 4 MiB).
//   node growth.cjs <transcript> <offset> <compactions>
// Prints {bytes, offset, compactions, firstAt}: the transcript's size, how far it has been read, the
// compactions counted up to there, and when its first record was written. Only the bytes past <offset>
// are read, so a long session's file is read in full once and then only as it grows.
'use strict'

const fs = require('fs')

// A compaction's own record. In a tool result the same text is escaped, so it never matches there.
const MARKER = Buffer.from('"type":"system","subtype":"compact_boundary"')
const CHUNK_BYTES = 1 << 20
const HEAD_BYTES = 64 * 1024

function countIn(buffer, end) {
  let count = 0
  for (let at = buffer.indexOf(MARKER); at !== -1 && at + MARKER.length <= end; at = buffer.indexOf(MARKER, at + 1)) {
    count++
  }
  return count
}

/**
 * Counts the markers that end past `offset`, reading in chunks that overlap by one marker less a byte.
 * The overlap starts before `offset` too, so a marker half written at the last reading counts once.
 */
function countFrom(fd, offset, size) {
  let count = 0
  let carry = Buffer.alloc(Math.min(offset, MARKER.length - 1))
  fs.readSync(fd, carry, 0, carry.length, offset - carry.length)
  for (let at = offset; at < size; ) {
    const length = Math.min(CHUNK_BYTES, size - at)
    const chunk = Buffer.alloc(length)
    const read = fs.readSync(fd, chunk, 0, length, at)
    if (read === 0) break
    const window = Buffer.concat([carry, chunk.subarray(0, read)])
    // A marker that ends inside the carried bytes was counted with the chunk before.
    count += countIn(window, window.length) - countIn(carry, carry.length)
    carry = window.subarray(Math.max(0, window.length - (MARKER.length - 1)))
    at += read
  }
  return count
}

/** When the transcript's first record was written, in ms; undefined when its head names no time. */
function firstTime(fd, size) {
  const head = Buffer.alloc(Math.min(HEAD_BYTES, size))
  fs.readSync(fd, head, 0, head.length, 0)
  const found = /"timestamp":"([^"]+)"/.exec(head.toString('utf8'))
  const ms = found ? Date.parse(found[1]) : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/** The transcript's growth, read on from an earlier reading; a file shorter than `offset` is read from the start. */
function growth(file, offset = 0, compactions = 0) {
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const isRestart = offset > size
    const from = isRestart ? 0 : offset
    const counted = (isRestart ? 0 : compactions) + countFrom(fd, from, size)
    return { bytes: size, offset: size, compactions: counted, firstAt: firstTime(fd, size) }
  } finally {
    fs.closeSync(fd)
  }
}

module.exports = { MARKER, CHUNK_BYTES, growth }

if (require.main === module) {
  const [file, offset, compactions] = process.argv.slice(2)
  if (!file) {
    process.stderr.write('usage: node growth.cjs <transcript> <offset> <compactions>\n')
    process.exit(2)
  }
  process.stdout.write(JSON.stringify(growth(file, Number(offset) || 0, Number(compactions) || 0)))
}
