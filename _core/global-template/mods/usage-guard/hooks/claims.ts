import type { EngineInterface } from 'claude-code'

import { dataDir } from './files'
import { live } from './live'
import { CLAIM } from './plan'

async function runClaimHelper($: EngineInterface, name: string): Promise<{ exitCode: number; stdout: string }> {
  return $.process.run(['node', '-e', CLAIM, await dataDir($), claimFolder(name)],{ timeoutMs: 10_000 })
}

const claimFolder = (name: string) => name.replace(/[^\w-]/g, '_')

/** True when some session has made the claim, read without making it. */
export async function hasClaim($: EngineInterface, name: string): Promise<boolean> {
  const entries = await $.fs.list(`${await dataDir($)}/claims`).catch(() => [])
  return entries.some(entry => entry.name === claimFolder(name))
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
