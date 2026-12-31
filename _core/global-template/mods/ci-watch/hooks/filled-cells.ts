import type { EngineInterface } from 'claude-code'

import { cloneHead, filesPast } from './head-reads'
import { onlyRewritesLines } from './patch-lines'

// Whether a push only fills open cells of the credential inventory, which an update asks the user about: a table row
// keeps every cell that says something, spacing aside, and one that was blank or "not known yet" may take any text but
// not be cleared. A cell that said something else is an edit, as a fix after a review is, so it keeps the research.

const INVENTORY = 'docs/security-posture.md'

// The cells of a Markdown table row, or none for a line that is not one.
const cellsOf = (line: string) =>
  /^\|.*\|\s*$/.test(line) ? line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim()) : []

const isOpen = (cell: string) => cell === '' || /^not known yet$/i.test(cell)

function onlyFillsCells(old: string, next: string): boolean {
  const [before, after] = [cellsOf(old), cellsOf(next)]
  return before.length > 0 && before.length === after.length
    && before.every((cell, at) => cell === after[at] || (isOpen(cell) && after[at] !== ''))
}

/** Whether the local commit `tip`, about to be pushed over `prHead`, changes nothing but open inventory cells. */
export async function fillsOpenCells(
  $: EngineInterface, { prHead, tip, clone }: { prHead: string; tip: string; clone?: string },
): Promise<boolean> {
  const commits = { baseTip: prHead, tip, clone }
  const [file, ...others] = (await filesPast($, commits)) ?? []
  if (file?.status !== 'modified' || file.paths[0] !== INVENTORY || others.length > 0) return false
  const patch = (await cloneHead($, commits).patchesOf([INVENTORY]))?.get(INVENTORY)
  return typeof patch === 'string' && onlyRewritesLines(patch, onlyFillsCells)
}
