import type { EngineInterface } from 'claude-code'

import { dataDir } from './files'
import { live } from './live'
import { CLAIM } from './plan'

async function runClaimHelper($: EngineInterface, name: string): Promise<{ exitCode: number; stdout: string }> {
  return $.process.run(['node', '-e', CLAIM, await dataDir($), name.replace(/[^\w-]/g, '_')], { timeoutMs: 10_000 })
}

/** True when this session won the claim, false when it was taken, null when the helper failed and nothing reached the
 * disk. */
export async function tryClaim($: EngineInterface, name: string): Promise<boolean | null> {
  if (live.handled.has(name)) return false
  live.handled.add(name)
  try {
    const { exitCode, stdout } = await runClaimHelper($, name)
    return exitCode === 0 ? stdout.trim() !== 'taken' : null
  } catch {
    return null
  }
}
