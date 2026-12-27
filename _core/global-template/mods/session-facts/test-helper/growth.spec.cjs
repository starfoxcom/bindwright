// Run: node --test test-helper/growth.spec.cjs
'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { tempFolder } = require('../../../../../engine/test/temp-folder.cjs')

const { CHUNK_BYTES, growth } = require('../scripts/growth.cjs')

const READER = path.join(__dirname, '..', 'scripts', 'growth.cjs')
const FIRST = '2026-11-12T03:00:00.000Z'
const boundary = () => JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'Compacted' })
// A tool result that quotes a boundary record holds it escaped, so it is not one.
const quoted = () => JSON.stringify({ type: 'user', message: { content: boundary() } })
const record = (fill = 'x') => JSON.stringify({ type: 'assistant', text: fill })

function transcript(lines) {
  const file = path.join(tempFolder('session-facts-growth-'), 's.jsonl')
  fs.writeFileSync(file, lines.map(line => `${line}\n`).join(''))
  return file
}

test('counts compaction records, not quotes of one, and names when the transcript began', () => {
  const head = JSON.stringify({ type: 'user', timestamp: FIRST })
  const file = transcript([head, boundary(), quoted(), record(), boundary()])
  const read = growth(file)
  assert.deepStrictEqual(read, {
    bytes: fs.statSync(file).size,
    offset: fs.statSync(file).size,
    compactions: 2,
    firstAt: Date.parse(FIRST),
  })
})

test('a record split across two chunks counts once', () => {
  const pad = record('p'.repeat(CHUNK_BYTES - 30))
  const file = transcript([pad, boundary(), record()])
  assert.strictEqual(growth(file).compactions, 1)
})

test('a later reading counts only what was added, a record half written at the last reading included', () => {
  const file = transcript([boundary(), record()])
  const first = growth(file)
  const next = boundary()
  const cut = 20
  fs.appendFileSync(file, next.slice(0, cut))
  const partial = growth(file, first.offset, first.compactions)
  assert.strictEqual(partial.compactions, 1)
  fs.appendFileSync(file, `${next.slice(cut)}\n${record()}\n`)
  assert.strictEqual(growth(file, partial.offset, partial.compactions).compactions, 2)
})

test('a transcript shorter than the last reading is read again from the start', () => {
  const file = transcript([boundary()])
  assert.strictEqual(growth(file, 10_000_000, 99).compactions, 1)
})

test('the command line prints the reading as JSON and refuses to run without a file', () => {
  const file = transcript([boundary()])
  const out = JSON.parse(execFileSync(process.execPath, [READER, file, '0', '0'], { encoding: 'utf8' }))
  assert.strictEqual(out.compactions, 1)
  assert.throws(() => execFileSync(process.execPath, [READER], { stdio: 'pipe' }), { status: 2 })
})
