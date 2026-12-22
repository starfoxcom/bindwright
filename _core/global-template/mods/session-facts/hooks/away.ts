// Away mode on the facts line. `/bindwright:away` writes ~/.bindwright/away.json while the user is out
// and `/bindwright:back` removes it, so every session, one started during the absence included, learns
// of it here. The file is state only: the line reads its `since` and nothing else, and the rules it
// names are this mod's own text, so nothing written into the file can instruct a session. The line also
// says where the prompt came from: the Remote Control bridge is the phone or the web. For the person, a row
// above the prompt and the State line, which copies the facts line's field, say that away mode is on.
import type { EngineInterface, PromptSubmitInput } from 'claude-code'

import { shortLocal } from './plan'

export const AWAY_FILE = '.bindwright/away.json'

const BACK_COMMAND = 'bindwright:back'

// The same text as the quote in the plugin's `/bindwright:away` skill; engine/test/away-rules.test.js
// fails when the two differ.
export const AWAY_RULES =
  'keep to your open tasks that need no one at the computer, one at a time, to done; hold what needs ' +
  'the user (a decision, a sign-off, a visual check, a login): say on the task and its issue what it ' +
  'waits on, and start its subject with "On hold:" until it moves, since the Claude app shows only task ' +
  'subjects and checkboxes; keep the task list current; file new work found on the way as an issue and ' +
  'hold it; never end a turn idle while work you can do remains; put questions for the user in your ' +
  'last reply; and run /close-session once every task is done or held, after 3 work turns in a row ' +
  'with nothing committed, merged or finished, or when the usage limits ask'

// An instruction, since a session told only that the user can type the command keeps it to itself.
const BACK_REMINDER =
  ' | typed at the computer: say in one line of this reply that away mode is still on and that ' +
  'typing /bindwright:back ends it'

// The day and local time the user left, `Sun 02:15`, or undefined when away mode is off or its file is unreadable.
export async function awaySince($: EngineInterface, offsetMinutes: number): Promise<string | undefined> {
  try {
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
    if (!home) return undefined
    const file = `${home}/${AWAY_FILE}`.replaceAll('\\', '/')
    const since = Date.parse(JSON.parse(String(await $.fs.read(file))).since)
    return Number.isFinite(since) ? shortLocal(since, offsetMinutes) : undefined
  } catch {
    return undefined
  }
}

// Whether a person may be at this session: a `-p` run or an SDK session draws on no surface. Only an
// empty list says no; a build without the call, a failed read or an answer that is not a list say yes,
// so a person's session never loses the away rules to it.
export async function isDrawnAnywhere($: EngineInterface): Promise<boolean> {
  try {
    const surfaces: unknown = await $.session.surfaces()
    return !Array.isArray(surfaces) || surfaces.length > 0
  } catch {
    return true
  }
}

/** What the person reads while away mode is on: the row above the prompt and the phone text. */
export function awayNotice(since: string): string {
  return `away mode on since ${since} · /bindwright:back ends it`
}

// The origin a prompt's facts line names. The command that ends away mode, typed at the computer, names
// none: its reply would otherwise say that away mode is still on.
export function promptOrigin(e: Pick<PromptSubmitInput, 'origin' | 'command'>): string | undefined {
  const origin = e.origin?.kind
  return origin === 'composer' && e.command?.name === BACK_COMMAND ? undefined : origin
}

// The facts line's away and origin fields. `origin` is what `promptOrigin` answers, undefined on a line
// that rides on a tool result.
export function awayPart(since: string | undefined, origin: string | undefined): string {
  const phone = origin === 'bridge' ? ' | via phone' : ''
  if (since === undefined) return phone
  const away = ` | away since ${since} (a reply's closing State line copies this field): ${AWAY_RULES}`
  const typedHere = origin === 'composer' ? BACK_REMINDER : ''
  return `${away}${phone}${typedHere}`
}
