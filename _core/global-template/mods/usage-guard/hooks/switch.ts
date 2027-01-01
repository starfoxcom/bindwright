import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionRateLimit } from 'claude-code'

import { type Account, isLiftedBySwitch, readAccount } from './account'
import { readMark } from './armstore'
import { changePause } from './files'
import { live } from './live'
import { bringForward, type Pause } from './plan'
import { notice } from './say'

// A /login to another account, seen from this session: the pause it made on the old account, and the card about an
// arm set by hand.

const armedWake = atom({ plugin: 'usage-guard', key: 'armed' } as const, null)
const accountView = atom({ plugin: 'usage-guard', key: 'account' } as const, null)
const figures = atom({ plugin: 'usage-guard', key: 'figures' } as const, null)

/** What a check knows of the login: the account signed in, this session's plan figures and whose they are. */
export type SwitchSeen = {
  account: Account | undefined
  rateLimits: readonly SessionRateLimit[]
  /** The id of the account the figures belong to, which after a switch stays the old one until new ones come. */
  figuresOf: string | undefined
  now: number
}

// A switch to an account with room ends a pause made on another one as an early reset does, but with no fence: the
// new account's windows run on their own clock. Only a session that reads the new account's figures ends it; one
// that still reads the old account's windows meets them by name in the ended pause (`isSwitchedAway`).
export async function endIfSwitched($: EngineInterface, pause: Pause, seen: SwitchSeen): Promise<Pause> {
  if (!seen.account || seen.figuresOf !== seen.account.id) return pause
  if (!isLiftedBySwitch(pause, seen.account, seen.rateLimits, { ...seen, wrapUpAt: live.wrapUpAt })) return pause
  const lifted = await changePause($, current => {
    const forward = bringForward(pause, current, seen.now)
    return forward && { ...forward, isAccountLift: true }
  })
  if (lifted.isWritten) {
    await notice($, `Signed in with an account that has room left (${seen.account.label}): the pause ends now.`)
  }
  return lifted.value ?? pause
}

// Plan figures carry no account, and an idle session keeps its last ones after a switch. So the account on record
// counts as theirs only from the check that first sees a window (a kind and its reset) the figures did not hold.
async function ownerOf(
  $: EngineInterface, rateLimits: readonly SessionRateLimit[], account: Account | undefined,
): Promise<string | undefined> {
  const windows = rateLimits.map(limit => `${limit.kind} ${Date.parse(limit.resetsAt ?? '')}`)
  const held = await read($, figures)
  if (held && windows.every(window => held.windows.includes(window))) return held.account
  // A failed login read names nobody: the next check asks again.
  if (!account) return undefined
  await update($, figures, () => ({ account: account.id, windows }))
  return account.id
}

export async function seeLogin($: EngineInterface, now: number): Promise<SwitchSeen> {
  const account = await readAccount($)
  const { rateLimits } = await $.session.usage().catch(() => ({ rateLimits: [] }))
  return { account, rateLimits, figuresOf: await ownerOf($, rateLimits, account), now }
}

/** The card about an arm set by hand that a switch held back when it ended the pause, for the arm at `wakeAt`. */
export async function raiseSwitchCard($: EngineInterface, wakeAt: number): Promise<void> {
  const label = (await readAccount($))?.label ?? 'another account'
  await update($, accountView, () => ({ card: { label, wakeAt } }))
}

export async function clearSwitchCard($: EngineInterface): Promise<void> {
  await update($, accountView, view => (view ? { ...view, card: null } : view))
}

/** How long a lift of every session counts: every running session checks within a minute. */
const LIFT_MARK_MS = 5 * 60_000

/** A lift of every session reached this one: its arm set by hand before the lift is due now, unless a pause holds. */
export async function isLiftAsked($: EngineInterface, pause: Pause | undefined, now: number): Promise<boolean> {
  const arm = await read($, armedWake)
  if (!arm || arm.wakeAt <= now) return false
  const mark = await readMark($, 'lift')
  const isHeld = pause?.status === 'active' && pause.wakeAt > now
  // Only sessions running when it was pressed: a session opened days later never starts work from an old press.
  const isRecent = mark !== undefined && now - mark.at <= LIFT_MARK_MS
  return mark !== undefined && isRecent && (arm.setAt ?? 0) < mark.at && !isHeld
}
