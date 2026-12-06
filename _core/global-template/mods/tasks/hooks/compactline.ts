import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

// Where this session compacts at a turn's end, as a share of the auto-compaction point, for session-facts'
// ctx row to mark; null while no such compaction would run. Written only when it changes.

const compactLine = atom({ plugin: 'tasks', key: 'compactLine' } as const, null)

export async function publishCompactLine($: EngineInterface, line: number | null): Promise<void> {
  if ((await read($, compactLine)) !== line) await update($, compactLine, () => line)
}
