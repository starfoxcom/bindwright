// A seat's turn and what a session hears when its background work outruns it. Pure functions, no engine
// access, so tests import them directly.

export type TurnSeat = { kind: 'work' | 'hold'; since: number; turnEnds?: number; until?: number }

/** When the seat's turn passes on: a hold taken while nobody waited counts to its own end. */
export function turnEndOf(seat: TurnSeat, turnMs: number): number {
  const turnEnds = seat.turnEnds ?? seat.since + turnMs
  return seat.kind === 'hold' ? Math.max(turnEnds, seat.until ?? 0) : turnEnds
}

export type WaitingLine = {
  line: { session: string }[]
  nextUp: { session: string } | null
  overruns?: Record<string, unknown>
}

/**
 * Whether a session besides `holder` may take the seat next: the helper's own rule, so a turn ends here
 * exactly when it ends there. A waiter whose background task runs off its turn takes no seat.
 */
export function othersWait(s: WaitingLine, holder: string): boolean {
  const overruns = s.overruns ?? {}
  const inLine = s.line.some(e => e.session !== holder && !overruns[e.session])
  return inLine || Boolean(s.nextUp && s.nextUp.session !== holder)
}

/**
 * The prompt that wakes a session whose background tasks run off the seat: its turn ended under them
 * (`turn-ended`), or one started after its seat had already gone to another session or been released (`late`).
 */
export function overrunWake(tasks: string[], turnMs: number, reason?: 'turn-ended' | 'late'): string {
  const refused = 'Heavy commands from this session are refused until it ends.'
  if (reason === 'late') {
    return (
      `[shared-pc] Background task ${tasks.join(', ')} started after this session's seat on the PC had gone, ` +
      `so it runs beside another session's turn. Stop it with TaskStop, or let it finish. ${refused}`
    )
  }
  return (
    `[shared-pc] Your ${duration(turnMs)} turn on the PC ended while background task ${tasks.join(', ')} ` +
    'still ran, and the seat passed to the next session in line. Stop it with TaskStop, or let it finish, ' +
    `then split that work into pieces that each fit one turn. ${refused}`
  )
}

/** Why a heavy command of that session is refused while those tasks run. */
export function overrunRefusal(tasks: string[], turnMs: number): string {
  return (
    `shared-pc: refused. Background task ${tasks.join(', ')} still runs outside this session's ` +
    `${duration(turnMs)} turn on the PC, so this session takes no seat until it ends. ` +
    'Stop it with TaskStop or wait for its notice, then run this again: it joins the line. ' +
    'If it already ended, release the PC (the pc tool, ' +
    'action release) to clear this.'
  )
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}
