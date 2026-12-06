import type { EngineInterface } from 'claude-code'

import { givenDir, parseObject } from './settings'

// What this mod reads from the other mods' data folders, never writing to them.

/** The tasks mod's own default for `compactAtPercent`, used while its settings name none. */
const TASKS_DEFAULT_COMPACT_AT_PERCENT = 85

/** A file in another mod's data folder, `mods-data/<mod>/<name>` under the Claude config folder. */
export async function modDataFile($: EngineInterface, mod: string, name: string): Promise<string> {
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  return `${configured ?? `${home}/.claude`}/mods-data/${mod}/${name}`.replaceAll('\\', '/')
}

// The tasks mod's options: its settings file over what it loaded with from the settings' pluginConfigs.
async function tasksOptions($: EngineInterface): Promise<Record<string, unknown>> {
  const saved = parseObject(await $.fs.read(await modDataFile($, 'tasks', 'settings.json')).then(String, () => ''))
  const configs = await $.settings.read().then(settings => settings.pluginConfigs, () => undefined)
  const loaded = (configs as Record<string, { options?: Record<string, unknown> }> | undefined)?.tasks?.options
  return { ...loaded, ...saved }
}

/**
 * Where the tasks mod compacts the session at a turn's end, as a share of the auto-compaction point: its
 * `compactAtPercent`. Undefined when that compaction never runs: the tasks mod is not running in this
 * session (it stamps `<session>.alive` while it runs), its keep-going or its line is off, or `isAutoCompactOn`
 * says the person turned automatic compaction off.
 */
export async function readCompactLine(
  $: EngineInterface,
  isAutoCompactOn: () => Promise<boolean>,
): Promise<number | undefined> {
  const alive = await modDataFile($, 'tasks', `${await $.session.id()}.alive`)
  if ((await $.fs.read(alive).then(() => true, () => false)) === false) return undefined
  const options = await tasksOptions($)
  if (options.keepGoing === false) return undefined
  const saved = options.compactAtPercent
  const percent = typeof saved === 'number' ? saved : TASKS_DEFAULT_COMPACT_AT_PERCENT
  if (!Number.isFinite(percent) || percent <= 0) return undefined
  return (await isAutoCompactOn()) ? percent / 100 : undefined
}
