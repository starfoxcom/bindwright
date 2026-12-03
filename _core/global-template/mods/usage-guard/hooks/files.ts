import type { EngineInterface } from 'claude-code'

import type { Fence, Pause } from './plan'
import { givenDir } from './settings'

// The mod's data folder and the shared pause file, read and written the same way by every part of the mod.

let dir: string | undefined

export async function dataDir($: EngineInterface): Promise<string> {
  if (dir) return dir
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  return (dir = `${configured ?? `${home}/.claude`}/mods-data/usage-guard`.replace(/\\/g, '/'))
}

export async function pausePath($: EngineInterface): Promise<string> {
  return `${await dataDir($)}/pause.json`
}

/** One of this mod's JSON files, or undefined when it is missing or unreadable. */
export async function readJson<T>($: EngineInterface, path: string): Promise<T | undefined> {
  try {
    return JSON.parse(String(await $.fs.read(path))) as T
  } catch {
    return undefined
  }
}

export async function readPause($: EngineInterface): Promise<Pause | undefined> {
  return readJson<Pause>($, await pausePath($))
}

/**
 * The version a file stands at, to write it only while nobody wrote it since (Claude Code 2.1.334 and later):
 * 0 for a missing file, undefined on a build that reports none or a stat that fails otherwise, where the write
 * is a plain one.
 */
export async function versionOf($: EngineInterface, path: string): Promise<number | undefined> {
  try {
    return (await $.fs.stat(path)).version
  } catch (error) {
    return /ENOENT/.test(`${(error as { code?: string })?.code ?? ''} ${String(error)}`) ? 0 : undefined
  }
}

/**
 * Writes `text` only while the file stands at `version`, or plainly when `version` is undefined. False when
 * another write landed since that version was read, or the write failed. A build before 2.1.334 answers a
 * conditional write with nothing, having written it plainly.
 */
export async function writeAtVersion(
  $: EngineInterface,
  path: string,
  text: string,
  version: number | undefined,
): Promise<boolean> {
  try {
    if (version === undefined) return (await $.fs.write(path, text), true)
    const written = await $.fs.write(path, text, { ifVersion: version })
    return written?.isSet ?? true
  } catch {
    return false
  }
}

/** How many times a change is read and tried again when other sessions keep writing the file meanwhile. */
const CHANGE_TRIES = 5

/**
 * Reads one of the mod's JSON files, asks `change` for its new value, and writes it only while nobody wrote
 * the file since the read, reading it again on a miss, so a change another session made meanwhile is never
 * lost. `change` answers undefined to leave the file as it is, and may run more than once, so it has no side
 * effects: the caller acts on what this answers. `value` is the file's value as this call left it, undefined
 * when it was missing or the tries ran out.
 */
export async function changeJson<T>(
  $: EngineInterface,
  path: string,
  change: (current: T | undefined) => T | undefined,
): Promise<{ value: T | undefined; isWritten: boolean }> {
  for (let tries = 0; tries < CHANGE_TRIES; tries++) {
    const version = await versionOf($, path)
    const current = await readJson<T>($, path)
    const next = change(current)
    if (next === undefined) return { value: current, isWritten: false }
    if (await writeAtVersion($, path, JSON.stringify(next, null, 2), version)) return { value: next, isWritten: true }
  }
  return { value: undefined, isWritten: false }
}

/** Changes the shared pause file as `changeJson` does. */
export async function changePause(
  $: EngineInterface,
  change: (current: Pause | undefined) => Pause | undefined,
): Promise<{ value: Pause | undefined; isWritten: boolean }> {
  return changeJson($, await pausePath($), change)
}

/** The early-reset fence (see `Fence`): its own file, so a later pause written over the pause file keeps it. */
export async function readFence($: EngineInterface): Promise<Fence> {
  return (await readJson<Fence>($, `${await dataDir($)}/fence.json`)) ?? {}
}

/** Changes the fence from what it holds now, as `changeJson` does. */
export async function changeFence($: EngineInterface, change: (fence: Fence) => Fence): Promise<void> {
  await changeJson<Fence>($, `${await dataDir($)}/fence.json`, fence => change(fence ?? {}))
}
