// The host's time of day. The hooks run in a sandbox with no time zone of its own (its clock reads UTC),
// so the host's UTC offset and zone name are read through node at set-up and again every hour, as
// session-facts and usage-guard do.

export type Zone = { offsetMinutes: number; name: string }

/** The command that prints the host's UTC offset in minutes and its zone name. */
export const READ_ZONE = [
  'node',
  '-e',
  'console.log(new Date().getTimezoneOffset() + " " + Intl.DateTimeFormat().resolvedOptions().timeZone)',
]

/** The host's local time of day, with its zone, the way usage-guard's card shows the same pause. */
export function clockTime(epochMs: number, zone: Zone): string {
  const local = new Date(epochMs - zone.offsetMinutes * 60_000)
  return `${local.toISOString().slice(11, 16)} (${zone.name})`
}
