import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { readPause } from './files'
import { nextWake } from './nextwake'
import { readPauseArm } from './pausearm'

// This session's next wake, which the slim line draws and session-facts reads for its line. Published where a wake
// changes and right before every prompt this mod submits, so the line that prompt carries names the wake as it is.

const armedWake = atom({ plugin: 'usage-guard', key: 'armed' } as const, null)
const wake = atom({ plugin: 'usage-guard', key: 'wake' } as const, null)

// The pause file is read only while something is armed, so an idle tick still reads only the card.
export async function publishWake($: EngineInterface): Promise<void> {
  const [arm, own] = [await read($, armedWake), await readPauseArm($)]
  const pause = arm || own ? await readPause($) : undefined
  const next = nextWake(arm, own, pause, await $.clock.now())
  if (JSON.stringify(await read($, wake)) !== JSON.stringify(next)) await update($, wake, () => next)
}

/** Submits a prompt of this mod's own, with the wake published first: never a line naming a wake that just moved. */
export async function submitPrompt($: EngineInterface, text: string): Promise<void> {
  await publishWake($).catch(() => undefined)
  await $.prompt.submit({ text }).catch(() => undefined)
}
