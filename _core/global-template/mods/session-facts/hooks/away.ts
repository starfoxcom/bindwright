// Away mode on the facts line. `/bindwright:away` writes ~/.bindwright/away.json while the user is out
// and `/bindwright:back` removes it, so every session, one started during the absence included, learns
// of it here. The line also says where the prompt came from: the Remote Control bridge is the phone or
// the web, and a prompt typed at the terminal while the file exists means the user is back.
import type { EngineInterface } from 'claude-code'

export const AWAY_FILE = '.bindwright/away.json'

// The local time the user left, `HH:MM`, or undefined when away mode is off or its file is unreadable.
export async function awaySince($: EngineInterface, offsetMinutes: number): Promise<string | undefined> {
  try {
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
    if (!home) return undefined
    const file = `${home}/${AWAY_FILE}`.replaceAll('\\', '/')
    const since = Date.parse(JSON.parse(String(await $.fs.read(file))).since)
    if (!Number.isFinite(since)) return undefined
    return new Date(since - offsetMinutes * 60_000).toISOString().slice(11, 16)
  } catch {
    return undefined
  }
}

// The facts line's away and origin fields. `origin` is the prompt's `e.origin.kind`, undefined on a line
// that rides on a tool result.
export function awayPart(since: string | undefined, origin: string | undefined): string {
  const phone = origin === 'bridge' ? ' | via phone' : ''
  if (since === undefined) return phone
  const away = ` | away since ${since}: follow the rules in ~/${AWAY_FILE}`
  const typedHere = origin === 'composer' ? ' | typed at the computer: ask whether to run /bindwright:back' : ''
  return `${away}${phone}${typedHere}`
}
