import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

// Where a turn's end may compact this session, as a share of the auto-compaction point, for session-facts'
// ctx row to mark; null while keep-going, the line or auto-compaction is off. Written only when it changes.

const compactLine = atom({ plugin: 'tasks', key: 'compactLine' } as const, null)

export async function publishCompactLine($: EngineInterface, line: number | null): Promise<void> {
  if ((await read($, compactLine)) !== line) await update($, compactLine, () => line)
}
