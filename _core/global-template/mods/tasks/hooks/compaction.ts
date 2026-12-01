import type { EngineInterface } from 'claude-code'

import { givenDir } from './settings'

// The compactions this mod starts itself: how full the context is against the auto-compaction point,
// whether the person turned auto-compaction off, and the call.

/** The context's tokens as a share of the auto-compaction point; undefined when the engine cannot say. */
export async function compactionFill($: EngineInterface): Promise<number | undefined> {
  try {
    const { context } = await $.session.usage({ breakdown: 'summary' })
    const compactsAt = context.breakdown?.autoCompactThreshold
    if (context.tokens === undefined || compactsAt === undefined || compactsAt <= 0) return undefined
    return context.tokens / compactsAt
  } catch {
    return undefined
  }
}

/**
 * Whether the person turned automatic compaction off: `DISABLE_AUTO_COMPACT` or `DISABLE_COMPACT`, or
 * auto-compact off in /config (`autoCompactEnabled`, in the settings or the global config). An unreadable
 * global config counts as off, since it may hold the switch.
 */
export async function isAutoCompactOff($: EngineInterface): Promise<boolean> {
  const isSet = (value: string | undefined) => Boolean(value) && !/^(0|false)$/i.test(value ?? '')
  if (isSet(await $.env.get('DISABLE_AUTO_COMPACT').catch(() => undefined))) return true
  if (isSet(await $.env.get('DISABLE_COMPACT').catch(() => undefined))) return true
  const settings = (await $.settings.read().catch(() => ({}))) as { autoCompactEnabled?: unknown }
  if (settings.autoCompactEnabled === false) return true
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const file = (configured ? `${configured}/.claude.json` : `${home}/.claude.json`).replace(/\\/g, '/')
  try {
    const config = JSON.parse(String(await $.fs.read(file))) as { autoCompactEnabled?: unknown }
    return config.autoCompactEnabled === false
  } catch {
    return true
  }
}

/** Compacts the session between turns. True when it compacted; false on a hook's veto or a refusal. */
export async function compactSession($: EngineInterface, instructions: string): Promise<boolean> {
  try {
    return (await $.session.compact({ instructions })).skip === undefined
  } catch {
    return false
  }
}
