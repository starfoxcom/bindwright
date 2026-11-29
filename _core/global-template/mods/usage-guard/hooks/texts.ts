import type { SessionRateLimit } from 'claude-code'

import type { ArmedWake, NextWake } from '../types'
import type { Pause } from './plan'
import { armFor, LIMIT_NAMES, limitName, reasonText } from './plan'

// What the person reads: the cards, the notes, the command's help, and the local time they all show.

// The clock's offset and zone name, asked of node once per load: the engine reports neither.
export const READ_ZONE = [
  'node',
  '-e',
  'console.log(new Date().getTimezoneOffset() + " " + Intl.DateTimeFormat().resolvedOptions().timeZone)',
]

export type Zone = { offsetMinutes: number; name: string }

/** The zone `READ_ZONE` printed, or undefined when it printed something else. */
export function zoneOf(stdout: string): Zone | undefined {
  const [offset, name] = stdout.trim().split(' ')
  return Number.isFinite(Number(offset)) && name ? { offsetMinutes: Number(offset), name } : undefined
}

/** A time as the cards and notes show it: weekday, date and minute in the zone, which is named. */
export function formatLocal(ms: number, zone: Zone): string {
  const local = new Date(ms - zone.offsetMinutes * 60_000)
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][local.getUTCDay()]
  return `${day} ${local.toISOString().slice(0, 16).replace('T', ' ')} (${zone.name})`
}

/** The arm's slim line: the wake as weekday and minute, what it waits for, how much of each plan window is
 * used (so the person can judge one more step before the limit), and the start of its reason. */
export function armLineText(wake: NextWake, zone: Zone, limits: readonly SessionRateLimit[] = []): string {
  const [day, , minute] = formatLocal(wake.wakeAt, zone).split(' ')
  const used = limits.map(limit => `${LIMIT_NAMES[limit.kind] ?? limit.kind} ${limit.percentUsed}%`).join(', ')
  const usage = used ? ` · used ${used}` : ''
  const reason = !wake.reason ? '' : ` · "${wake.reason.length > 40 ? `${wake.reason.slice(0, 39)}…` : wake.reason}"`
  return `⏰ resumes ${day} ${minute} · ${wake.waitsFor}${usage}${reason}`
}

/** An arm set by hand that came due while a pause holds: it rides on with the pause, and the person is told. */
export function heldByPauseText(armedFor: string, armedAt: string, pauseAt: string): string {
  return (
    `The wake you armed for ${armedAt}, ${armedFor}, came while a usage pause still holds on this account, ` +
    `until ${pauseAt}. This session resumes then, with the pause.`
  )
}

/** Plain /usage-guard's answer: the pause or its absence, then a standing arm and the last compaction. */
export function statusText(s: {
  pause?: Pause
  armAt?: number
  lastCompaction?: string
  wrapUpAt: number
  zone: Zone
}): string {
  const armed = s.armAt === undefined ? '' : ` Armed to resume at ${formatLocal(s.armAt, s.zone)}.`
  const compacted = s.lastCompaction ? `\nLast compaction, ${s.lastCompaction}` : ''
  if (s.pause?.status !== 'active')
    return `No usage pause. Sessions wrap up at ${s.wrapUpAt}% of any plan window.${armed}${compacted}`
  const resumes = `Resumes at ${formatLocal(s.pause.wakeAt, s.zone)}.`
  return `Paused: ${limitName(s.pause)} at ${s.pause.percentUsed}%. ${resumes}${armed}${compacted}`
}

export function pausedText(pause: Pause, wakeText: string): string {
  return (
    `${limitName(pause)} plan usage at ${pause.percentUsed}%. Sessions save their work and pause. Work ` +
    `resumes on its own at ${wakeText}.`
  )
}

/** The note a session leaves when it joins a pause another session started. */
export function joinedPauseText(pause: Pause, wakeText: string): string {
  return (
    `Plan limits are nearly used up (${limitName(pause)} at ${pause.percentUsed}%). Work resumes at ` +
    `${wakeText}: a session with saved work then goes on by itself, and one with nothing ` +
    `on record is told. /usage-guard disarm skips the automatic resume here, disarm-global in every session.`
  )
}

/** At a pause, in a session that changed nothing: it does not wake by itself. */
export function nothingToSaveText(pause: Pause, resumeAt: string): string {
  return (
    `${limitName(pause)} plan usage at ${pause.percentUsed}%: nothing to save here, so this session does not ` +
    `wake by itself at ${resumeAt}; /usage-guard arm 5h|week sets it to. /usage-guard disarm-global skips ` +
    'the automatic resume of every session.'
  )
}

/** At a pause, in the session that worked: it saves its work and resumes it at the wake. */
export function savingText(pause: Pause, resumeAt: string): string {
  return (
    `${limitName(pause)} plan usage at ${pause.percentUsed}%: saving work now. Work resumes on its own at ` +
    `${resumeAt}. /usage-guard disarm skips the automatic resume here, disarm-global in every session.`
  )
}

/** Told to a turn still running at a pause: the wrap-up waits for it to end. */
export function finishStepText(pause: Pause): string {
  return (
    `[usage-guard] Plan usage at ${pause.percentUsed}%. Finish the current step and end this turn ` +
    'now; the wrap-up runs right after.'
  )
}

/** The answer to `/usage-guard arm`: the wake's full date and how far off it is, so a wrong one shows. */
export function armedText(arm: ArmedWake, wakeText: string, untilText: string): string {
  const reason = arm.reason ? ` ${reasonText(arm.reason)}` : ''
  return (
    `Armed: this session resumes its saved work at ${wakeText} (${untilText}), ${armFor(arm.kind)}.${reason} ` +
    '/usage-guard disarm cancels it.'
  )
}

export const CANCELLED_TEXT =
  'Automatic resume cancelled for every session. Run /start-session (or /session-start) in a session ' +
  'when you want to pick its saved work back up.'

// When a claim helper fails at the wake: whether this session should go on by itself is not known.
export const UNCONFIRMED_NOTICE =
  'Plan limits have reset. Whether this session should go on by itself could not be confirmed, so it waits ' +
  'for you; resume it by hand.'

// The card asking about an arm set with nothing pending.
export function questionText(wakeText: string): string {
  return (
    `Armed to resume at ${wakeText}, but nothing is pending here (no open task that is not on hold), so the ` +
    'wake-up will have nothing to do.'
  )
}

export type Tone = 'green' | 'blue' | 'yellow'

// yellow: the person may act (cancel the resume, run /start-session); blue: information; green: good news.
export function cardTone(id: string): Tone {
  if (id.startsWith('reset:')) return 'green'
  return id.startsWith('cancelled:') ? 'blue' : 'yellow'
}

export type CardButton = { key: string; label: string; isPrimary?: boolean; onPress: () => unknown }
export type Card = { key: string; tone: Tone; text: string; buttons: CardButton[] }

export const COMMAND_TEXT =
  'Usage pause status. Also: arm 5h|week|HH:MM [compact] ["reason"], disarm, disarm-global, lift, lift-all, ' +
  'settings, set'
export const ARGUMENT_HINT =
  '[help | settings | set | phone | arm 5h|week|HH:MM [compact] ["reason"] | disarm | disarm-global | lift | ' +
  'lift-all | adopt]'
export const HELP = [
  '/usage-guard: pauses a session before a plan window runs out and resumes it after the reset.',
  '  /usage-guard                      the pause status and the wrap-up level',
  '  /usage-guard arm 5h|week          resume this session after that window resets',
  '  /usage-guard arm HH:MM            resume it at that 24-hour time (21:05), the next time it comes',
  '  /usage-guard arm ... compact      the same, and compact the session now',
  '  /usage-guard arm ... "reason"     the same; the wake hands the session the quoted reason',
  '  /usage-guard disarm               drop this session\'s resume, set by hand or by a pause',
  '  /usage-guard disarm-global        drop every session\'s resume, and end the pause',
  '  /usage-guard lift                 resume now the work this session was armed for by hand',
  '  /usage-guard lift-all             the same in every session armed by hand, unless a pause holds',
  '  /usage-guard adopt [keep | drop]  run here the work a closed session missed (keep: leave saved work',
  '                                    for that session; drop: forget it)',
  '  /usage-guard settings             open the settings pane',
  '  /usage-guard set <name> <value>   change a setting; with no name, list them',
  '  /usage-guard phone                the same as text, for phone chats',
  '  /usage-guard help                 this list',
].join('\n')
