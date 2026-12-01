// The PRs a main session opened without research, each with the commit id its check saw. The record is one file beside
// the session files, shared by every session, so a restarted session keeps its pins. The rules for when a merge runs
// are in first-round.ts; this file reads, changes and writes the record.

import type { EngineInterface } from 'claude-code'

import { ghApi } from './nothing-new'
import { dataFolder, ensureDir } from './store'

export type FreshPin = { repo: string; number: number; tip: string }

// What a record that cannot be read stands for. No PR has number 0, so the pin covers every merge, and an empty tip
// is no commit id, so no merge names it.
const UNREADABLE_PIN: FreshPin = { repo: '', number: 0, tip: '' }

const PINS_FILE = 'fresh-pins.json'

const isPin = (value: unknown): value is FreshPin => {
  const pin = value as Partial<FreshPin> | null
  return typeof pin?.repo === 'string' && Number.isInteger(pin.number) && typeof pin.tip === 'string'
}

function parseJson(text: unknown): unknown {
  try {
    return JSON.parse(String(text))
  } catch {
    return undefined
  }
}

/** Every pin on record. A missing file holds none; a file that cannot be read or parsed holds one unreadable pin. */
export async function readPins($: EngineInterface): Promise<FreshPin[]> {
  const folder = await dataFolder($)
  const listed = await $.fs.list(folder).catch(() => [])
  if (!listed.some(entry => entry.name === PINS_FILE)) return []
  const parsed = parseJson(await $.fs.read(`${folder}/${PINS_FILE}`).catch(() => undefined))
  return Array.isArray(parsed) && parsed.every(isPin) ? parsed : [UNREADABLE_PIN]
}

// Writes the record as `change` makes it from the record as it stands, read right before the write.
async function changePins($: EngineInterface, change: (pins: FreshPin[]) => FreshPin[]): Promise<void> {
  const folder = await dataFolder($)
  await ensureDir($, folder)
  await $.fs.write(`${folder}/${PINS_FILE}`, JSON.stringify(change(await readPins($))))
}

const samePin = (a: FreshPin, b: FreshPin) => a.repo === b.repo && a.number === b.number && a.tip === b.tip

/** Adds a pin to the record. */
export async function addPin($: EngineInterface, pin: FreshPin): Promise<void> {
  await changePins($, pins => [...pins, pin])
}

/** Takes the given pins off the record, each matched by its repo, number and tip. */
export async function removePins($: EngineInterface, gone: readonly FreshPin[]): Promise<void> {
  await changePins($, pins => pins.filter(pin => !gone.some(found => samePin(found, pin))))
}

/**
 * The candidates whose PR GitHub reports closed, which are also taken off the record. A candidate of number 0 has no
 * PR to ask about, and a read GitHub does not answer keeps its pin.
 */
export async function dropClosedPins($: EngineInterface, candidates: readonly FreshPin[]): Promise<FreshPin[]> {
  const closed: FreshPin[] = []
  for (const pin of candidates) {
    const state = pin.number === 0 ? undefined : await ghApi($, `repos/${pin.repo}/pulls/${pin.number}`, '.state')
    if (state === 'closed') closed.push(pin)
  }
  if (closed.length > 0) await removePins($, closed)
  return closed
}
