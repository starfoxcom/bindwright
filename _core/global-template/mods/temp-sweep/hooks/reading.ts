import type { TempReading } from '../types'

// The temp folder's reading as the row and the command show it, and the checks on a reading the
// sweep script or the shared store hands back. Nothing here touches the engine.

export const GIB = 1024 ** 3
// How long a reading or a failed measure holds every session's timer back from a measure of its own.
export const FRESH_FOR_MS = 20 * 60_000
// The timer's period.
export const MEASURE_EVERY_MS = 30 * 60_000
export const NO_READING_TEXT = 'No reading yet; ask again in a moment.'
export const NO_ROOT_TEXT =
  "Claude Code's temp folder was not found, so nothing is measured or deleted."

/** What the sweep script prints: a reading without the time it was taken. */
export type Sweep = Omit<TempReading, 'at'>

const MIB = 1024 ** 2

/** A size with its unit: GB to one decimal from 1 GB up, whole MB below it. */
export function sizeText(bytes: number): string {
  return bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.round(bytes / MIB)} MB`
}

function isSweep(value: unknown): value is Sweep {
  const sweep = value as Sweep
  return (
    (sweep?.root === null || typeof sweep?.root === 'string') &&
    Number.isFinite(sweep.totalBytes) &&
    Number.isFinite(sweep.freeableBytes)
  )
}

/** The sweep script's line, or undefined when the output holds no such line. */
export function parseSweep(stdout: string): Sweep | undefined {
  const line = stdout.trim().split(/\r?\n/).pop() ?? ''
  try {
    const parsed: unknown = JSON.parse(line)
    if (!isSweep(parsed)) return undefined
    return { root: parsed.root, totalBytes: parsed.totalBytes, freeableBytes: parsed.freeableBytes }
  } catch {
    return undefined
  }
}

/** A reading the shared store holds, when its fields have the right types. */
export function readReading(stored: unknown): TempReading | undefined {
  const reading = stored as TempReading
  if (!Number.isFinite(reading?.at) || !isSweep(reading)) return undefined
  const { root, totalBytes, freeableBytes } = reading
  return { at: reading.at, root, totalBytes, freeableBytes }
}

/**
 * The reading to show from the store's and this session's own: one that found the temp folder over one
 * that did not, then the newer, the own one on a tie.
 */
export function shownReading(stored?: TempReading, own?: TempReading): TempReading | undefined {
  if (!stored) return own
  if (!own) return stored
  if ((own.root === null) !== (stored.root === null)) return own.root === null ? stored : own
  return own.at >= stored.at ? own : stored
}

/**
 * Whether the timer should take a reading: neither a reading nor a failed measure (`failedAt`, epoch ms)
 * is known, or the newer of them is FRESH_FOR_MS old. That window is shorter than the timer's period, so
 * a tick always finds the reading of its own tick before due, however late either was stamped, while a
 * reading another session took since then holds it.
 */
export function isStale(reading: TempReading | undefined, now: number, failedAt = Number.NaN): boolean {
  const last = Math.max(reading?.at ?? -Infinity, Number.isFinite(failedAt) ? failedAt : -Infinity)
  return now - last >= FRESH_FOR_MS
}

/** The row's text and whether it has a clean button; null when the row is hidden. */
export function rowView(
  reading: TempReading | null,
  warnBytes: number,
  isCleaning: boolean,
): { text: string; canClean: boolean } | null {
  if (!reading || reading.root === null || reading.totalBytes < warnBytes) return null
  const temp = `🗑 temp ${sizeText(reading.totalBytes)}`
  if (isCleaning) return { text: `${temp} · cleaning…`, canClean: false }
  if (reading.freeableBytes === 0) return { text: temp, canClean: false }
  return { text: `${temp} · ${sizeText(reading.freeableBytes)} can be freed`, canClean: true }
}

/** The command's text for the last reading. */
export function readingText(reading: TempReading | null): string {
  if (!reading) return NO_READING_TEXT
  if (reading.root === null) return NO_ROOT_TEXT
  const temp = `temp ${sizeText(reading.totalBytes)}`
  if (reading.freeableBytes === 0) return temp
  return `${temp} · ${sizeText(reading.freeableBytes)} can be freed`
}
