#!/usr/bin/env node
// shared-pc state helper. Every change to the shared seat/line state goes through here, under a mutex
// directory (mkdir is atomic on NTFS and POSIX). The hooks module reads state.json directly and only
// spawns this helper to change it. Output: one line of JSON on stdout.
'use strict'

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

// Same data root as the other global mods (mods-data/<mod>), outside every mod folder so writes here
// never hot-reload a mod.
const DIR =
  process.env.SHARED_PC_DIR ||
  path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'mods-data', 'shared-pc')
const SESSIONS = path.join(DIR, 'sessions')
const STATE = path.join(DIR, 'state.json')
const LOG = path.join(DIR, 'log.jsonl')
const MUTEX = path.join(DIR, '.mutex')

const ALIVE_MS = Number(process.env.SHARED_PC_ALIVE_MS || 45_000)
const LINGER_MS = Number(process.env.SHARED_PC_LINGER_MS || 60_000)
const NEXT_UP_MS = 3 * 60_000
const REQUEST_TTL_MS = 15 * 60_000
const MUTEX_STALE_MS = 5_000
const WAIT_POLL_MS = Number(process.env.SHARED_PC_POLL_MS || 2_000)
const SESSION_FILE_TTL_MS = 24 * 60 * 60_000
// The longest a hold lasts: one test or command, so a waiting session is not kept past a turn.
const MAX_HOLD_MINUTES = 15
// A seat's turn, from the moment it is granted: once it is over and another session waits, the seat
// passes to it, whatever the holder still runs, background tasks included.
const TURN_MS = Number(process.env.SHARED_PC_TURN_MS || MAX_HOLD_MINUTES * 60_000)

const now = () => Date.now()
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// The mutex directory holds an `owner` file with the holder's token; its mtime is when it was taken.
// Only the holder removes it, and a breaker only moves away the very mutex it judged stale, so a writer
// that stalls past MUTEX_STALE_MS can lose its mutex but never removes the next writer's.
const OWNER = path.join(MUTEX, 'owner')
let held = null

class MutexLost extends Error {}

function ownerOf(dir) {
  try {
    const file = path.join(dir, 'owner')
    return { token: fs.readFileSync(file, 'utf8'), at: fs.statSync(file).mtimeMs }
  } catch {
    // Taken but not stamped yet (or the holder crashed in between): the folder's own time counts.
    try {
      return { token: '', at: fs.statSync(dir).mtimeMs }
    } catch {
      return null
    }
  }
}

// The state folder and its sessions folder. The hooks module writes heartbeats there through an fs that
// makes no folders, so both exist by the time it first asks where the state lives.
function makeDirs() {
  fs.mkdirSync(SESSIONS, { recursive: true })
}

// A wait gives up when the mutex stops changing hands for MUTEX_STUCK_MS (a holder past
// MUTEX_STALE_MS is broken anyway), or past MUTEX_CAP_MS in all. A line of quick holders, each slowed
// by a busy disk or a virus scanner, keeps the wait going up to the cap, which stays under the 20 s
// the mod's hooks give one pcctl call, so a claim the cap ends still answers with its own error.
const MUTEX_STUCK_MS = 10_000
const MUTEX_CAP_MS = 15_000

function lock() {
  makeDirs()
  const token = `${process.pid}-${now()}-${Math.random().toString(36).slice(2, 10)}`
  const giveUp = now() + MUTEX_CAP_MS
  let lastOwner
  let lastChange = now()
  for (;;) {
    try {
      fs.mkdirSync(MUTEX)
      // Stamped only if no one has: the first stamp on a folder owns it.
      fs.writeFileSync(OWNER, token, { flag: 'wx' })
      held = token
      return
    } catch (err) {
      // A breaker moved the folder aside before the stamp: ENOENT, or EEXIST when another writer's
      // folder took the path and was stamped first. Not ours either way: try again.
      if (err.code !== 'EEXIST' && err.code !== 'ENOENT') throw err
    }
    const owner = ownerOf(MUTEX)?.token
    if (owner !== lastOwner) {
      lastOwner = owner
      lastChange = now()
    }
    breakStale()
    if (now() - lastChange > MUTEX_STUCK_MS) {
      throw new Error(`mutex timeout: one holder kept it for ${MUTEX_STUCK_MS / 1000} s`)
    }
    if (now() > giveUp) throw new Error(`mutex timeout: still waiting after ${MUTEX_CAP_MS / 1000} s`)
    sleep(10 + Math.floor(Math.random() * 20))
  }
}

// A mutex stamped this long ago belongs to a writer that crashed or stalled. Rename is atomic, so one
// breaker wins; it then checks that it moved the mutex it judged stale, and hands back one that was
// released and taken again in between, once stamped: an unstamped one is a newcomer's, whose stamp then
// fails and who takes the mutex again, so it is not handed back. Left out of reach: a third writer
// creating the folder in the microseconds between that check and the hand-back.
function breakStale() {
  const seen = ownerOf(MUTEX)
  if (!seen || now() - seen.at <= MUTEX_STALE_MS) return
  const aside = `${MUTEX}.stale-${now()}-${process.pid}`
  try {
    fs.renameSync(MUTEX, aside)
  } catch {
    return
  }
  const moved = ownerOf(aside)
  if (moved && moved.token && moved.token !== seen.token) {
    try {
      fs.renameSync(aside, MUTEX)
      return
    } catch {
      log({ op: 'mutex-restore-failed', owner: moved.token })
    }
  }
  log({ op: 'mutex-broken', owner: seen.token })
}

const owns = () => held !== null && ownerOf(MUTEX)?.token === held

function unlock() {
  const token = held
  held = null
  if (token && ownerOf(MUTEX)?.token === token) {
    // Moved aside before removal and checked again, so a breaker's swap in between is put back.
    const mine = `${MUTEX}.release-${token}`
    try {
      fs.renameSync(MUTEX, mine)
      if (ownerOf(mine)?.token === token) fs.rmSync(mine, { recursive: true, force: true })
      else fs.renameSync(mine, MUTEX)
    } catch {}
  } else if (token) log({ op: 'mutex-lost', owner: token })
  // Mutexes moved aside by breakers (or by a holder that died before removing its own): removed once
  // nobody can still be checking them.
  for (const name of safeList(DIR)) {
    const at = /^\.mutex\.(?:stale-(\d+)-|release-\d+-(\d+)-)/.exec(name)
    if (at && now() - Number(at[1] ?? at[2]) > 60_000) fs.rmSync(path.join(DIR, name), { recursive: true, force: true })
  }
}

// Runs one operation under the mutex. A writer whose mutex was broken while it stalled writes nothing
// and runs the operation again from the state as it is now.
function locked(op, args) {
  for (let attempt = 1; ; attempt++) {
    lock()
    try {
      return apply(op, args)
    } catch (err) {
      if (!(err instanceof MutexLost) || attempt >= 3) throw err
    } finally {
      unlock()
    }
  }
}

function safeList(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE, 'utf8'))
    return {
      seat: s.seat ?? null,
      line: s.line ?? [],
      nextUp: s.nextUp ?? null,
      requests: s.requests ?? [],
      overruns: s.overruns ?? {},
      updatedAt: s.updatedAt ?? 0,
    }
  } catch {
    return { seat: null, line: [], nextUp: null, requests: [], overruns: {}, updatedAt: 0 }
  }
}

function writeState(s) {
  s.updatedAt = now()
  const tmp = `${STATE}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1))
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, STATE)
      return
    } catch (err) {
      // A reader holding state.json open blocks the replace on Windows for a moment.
      if (i >= 50 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err
      sleep(10)
    }
  }
}

// The log is capped: past LOG_CAP it moves to log.1.jsonl (replacing the older one), so the folder never
// holds more than about twice the cap.
const LOG_CAP = 256 * 1024

function log(entry) {
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > LOG_CAP) fs.renameSync(LOG, path.join(DIR, 'log.1.jsonl'))
    fs.appendFileSync(LOG, JSON.stringify({ at: now(), ...entry }) + '\n')
  } catch {}
}

function sessions() {
  const out = {}
  for (const name of safeList(SESSIONS)) {
    if (!name.endsWith('.json')) continue
    const file = path.join(SESSIONS, name)
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (now() - s.lastBeat > SESSION_FILE_TTL_MS) fs.rmSync(file, { force: true })
      else out[s.id] = s
    } catch {}
  }
  return out
}

const isAlive = (all, id) => all[id] !== undefined && now() - all[id].lastBeat < ALIVE_MS

function beat(id) {
  const file = path.join(SESSIONS, `${id}.json`)
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'))
    s.lastBeat = now()
    fs.writeFileSync(file, JSON.stringify(s))
  } catch {}
}

// Brings the state up to date: drops dead sessions, ends expired seats, holds and reservations, and
// hands a free seat to the front of the line.
function normalize(s, all) {
  const t = now()
  s.line = s.line.filter(entry => {
    const keep = isAlive(all, entry.session)
    if (!keep) log({ op: 'pruned-from-line', session: entry.session })
    return keep
  })
  if (s.nextUp && (t > s.nextUp.until || !isAlive(all, s.nextUp.session))) s.nextUp = null
  for (const id of Object.keys(s.overruns)) if (!isAlive(all, id)) delete s.overruns[id]
  if (s.seat) {
    const seat = s.seat
    let reason = null
    if (!isAlive(all, seat.session)) reason = 'holder-gone'
    else if (isTurnOver(s, seat, t)) reason = 'turn-ended'
    else if (seat.kind === 'hold' && t > seat.until && !isSeatIdle(seat)) endHoldOnBusySeat(seat, t)
    else if (seat.kind === 'hold' && t > seat.until) reason = 'hold-ended'
    else if (seat.kind === 'work' && seat.running === 0 && seat.tasks.length === 0 && t - seat.lastHeavyEnd > LINGER_MS)
      reason = 'linger-ended'
    if (reason) {
      log({ op: 'seat-freed', session: seat.session, reason, heldMs: t - seat.since })
      if (reason === 'turn-ended') keepOverrun(s, seat, t)
      s.seat = null
    }
  }
  if (!s.seat && s.line.length > 0) {
    const reserved = s.nextUp && !s.line.some(e => e.session === s.nextUp.session)
    const first = eligibleLine(s)[0]
    if (!reserved && first) grant(s, s.line.splice(s.line.indexOf(first), 1)[0])
  }
  // Skip-the-line requests: shown in every session until answered; an unanswered one ends when its
  // session dies, when nobody is ahead of it any more (it got the seat, or the PC went free), or after
  // 15 minutes. An answered one waits for its session to read it (`ack`), unless that session died.
  // Swept after the seat changes hands, so a request that just stopped mattering ends in the same pass.
  s.requests = s.requests.filter(r => {
    if (!isAlive(all, r.session)) return false
    if (r.answer) return true
    return !s.overruns[r.session] && isBehind(s, r.session) && t - r.at < REQUEST_TTL_MS
  })
  return s
}

// Whether another session would use the PC before this one: the seat, a reservation, or a place
// earlier in the line. Only then is there anything to ask to skip. The seat holder is never behind, and
// with the seat free the reservation holder is not either (it may take the seat now): the exact
// opposite of `mayTakeFreeSeat` there.
function isBehind(s, id) {
  if (s.seat) return s.seat.session !== id
  if (s.nextUp) return s.nextUp.session !== id
  const line = eligibleLine(s)
  const position = line.findIndex(e => e.session === id)
  return position === -1 ? line.length > 0 : position > 0
}

// The line entries that may take the seat, oldest first. A session whose background task runs off its
// turn keeps its place but takes no seat until the task ends; every reader of the line goes through here.
function eligibleLine(s) {
  return s.line.filter(e => !s.overruns[e.session])
}

// Whether the seat's turn is over with another session waiting for it. A hold taken while nobody waited
// keeps its own end, itself at most MAX_HOLD_MINUTES away.
function isTurnOver(s, seat, t) {
  return t > currentEnd(seat) && othersWait(s, seat.session)
}

function currentEnd(seat) {
  const turnEnds = seat.turnEnds ?? seat.since + TURN_MS
  return seat.kind === 'hold' ? Math.max(turnEnds, seat.until) : turnEnds
}

// A hold over work that still runs ends back as the work seat it was, inside the same turn.
function endHoldOnBusySeat(seat, t) {
  delete seat.until
  delete seat.reason
  Object.assign(seat, { kind: 'work', running: seat.running || 0, tasks: seat.tasks || [], lastHeavyEnd: t })
}

// A seat taken from its holder at its turn's end while its background tasks still run: the holder is
// told (the hooks module wakes it) and its heavy work is refused until those tasks end.
function keepOverrun(s, seat, t) {
  if (!seat.tasks || seat.tasks.length === 0) return
  s.overruns[seat.session] = { tasks: [...seat.tasks], at: t, woken: false, reason: 'turn-ended' }
  if (s.nextUp && s.nextUp.session === seat.session) s.nextUp = null
  log({ op: 'overrun', session: seat.session, tasks: seat.tasks })
}

// A background task started by a command that outlasted its seat: the session takes the free seat for
// it, or, with the seat elsewhere, the task outruns its turn like one the seat held.
function trackLateTask(s, id, task, t) {
  if (mayTakeFreeSeat(s, id)) {
    s.line = s.line.filter(e => e.session !== id)
    grant(s, { session: id, kind: 'work', label: 'background task' })
    s.seat.tasks.push(task)
    return
  }
  const prior = s.overruns[id]
  s.overruns[id] = prior
    ? { ...prior, tasks: [...prior.tasks, task] }
    : { tasks: [task], at: t, woken: false, reason: 'late' }
  if (s.nextUp && s.nextUp.session === id) s.nextUp = null
  log({ op: 'overrun', session: id, tasks: [task] })
}

// retry: the refused op, which the session runs again once the task is gone ('hold', 'ask').
function overrunError(overrun, retry) {
  return (
    `background task ${overrun.tasks.join(', ')} still runs outside this session's turn on the PC; ` +
    `stop it or wait for it to end (release the PC to clear this if it already ended), then ${retry} again`
  )
}

function grant(s, entry) {
  const t = now()
  // The tickets of the session's commands that waited in line for this seat and have yet to start.
  const unstarted = entry.tickets || []
  s.seat =
    entry.kind === 'hold'
      ? {
          session: entry.session,
          kind: 'hold',
          since: t,
          turnEnds: t + TURN_MS,
          until: t + entry.minutes * 60_000,
          reason: entry.reason,
          label: entry.label,
          unstarted,
        }
      : {
          session: entry.session,
          kind: 'work',
          since: t,
          turnEnds: t + TURN_MS,
          running: 0,
          unstarted,
          tasks: [],
          lastHeavyEnd: t,
          label: entry.label,
        }
  if (s.nextUp && s.nextUp.session === entry.session) s.nextUp = null
  log({ op: 'seat-granted', session: entry.session, kind: s.seat.kind, waitedMs: entry.since ? t - entry.since : 0 })
}

// A session waits in one line entry, which holds a ticket for each of its waiting work commands.
function enqueue(s, entry) {
  const at = s.line.findIndex(e => e.session === entry.session)
  if (at >= 0) {
    const tickets = [...(s.line[at].tickets || []), ...(entry.tickets || [])]
    s.line[at] = { ...s.line[at], ...entry, since: s.line[at].since, tickets }
    return
  }
  if (s.nextUp && s.nextUp.session === entry.session) {
    s.line.unshift(entry)
    s.nextUp = null
  } else s.line.push(entry)
}

function view(s, all, id) {
  const position = s.line.findIndex(e => e.session === id)
  return {
    seat: s.seat,
    line: s.line,
    nextUp: s.nextUp,
    requests: s.requests,
    mine: s.seat && s.seat.session === id ? 'seat' : position >= 0 ? 'line' : 'none',
    position: position >= 0 ? position + 1 : 0,
    names: Object.fromEntries(
      Object.values(all)
        .filter(x => isAlive(all, x.id))
        .map(x => [x.id, x.name]),
    ),
  }
}

function resolveTarget(all, target) {
  const live = Object.values(all).filter(x => isAlive(all, x.id))
  const lower = target.toLowerCase()
  const hits = live.filter(x => x.id === target || x.name.toLowerCase() === lower || x.id.startsWith(target))
  return hits.length === 1 ? hits[0].id : null
}

// Whether another session waits for the seat: in line, or holding the reservation.
function othersWait(s, id) {
  return eligibleLine(s).some(e => e.session !== id) || Boolean(s.nextUp && s.nextUp.session !== id)
}

// Whether the seat runs nothing of its holder's: no command or background task left, and no command
// granted the seat from the line that has yet to start, whatever its kind (a work seat turned into a hold
// keeps its tickets).
function isSeatIdle(seat) {
  const hasTasks = Boolean(seat.tasks && seat.tasks.length > 0)
  const hasUnstarted = Boolean(seat.unstarted && seat.unstarted.length > 0)
  return !(seat.running > 0) && !hasTasks && !hasUnstarted
}

// A waiting command's own mark, so its start and its giving up each remove only it, at most once.
function newTicket() {
  return crypto.randomBytes(6).toString('hex')
}

// Takes `ticket` off the seat's commands yet to start, when the seat is `id`'s.
function removeUnstarted(s, id, ticket) {
  if (s.seat && s.seat.session === id && s.seat.unstarted) {
    s.seat.unstarted = s.seat.unstarted.filter(x => x !== ticket)
  }
}

// Whether `id` may take a free seat now: no background task of its runs off its turn, and it holds the
// reservation, or nobody else does and it is first.
function mayTakeFreeSeat(s, id) {
  if (s.seat || s.overruns[id]) return false
  if (s.nextUp) return s.nextUp.session === id
  const first = eligibleLine(s)[0]
  return !first || first.session === id
}

// Moves `target` to the front of the line, behind the seat holder, or reserves the next seat for it.
function jump(s, all, target) {
  if (s.seat && s.seat.session === target) return { ...view(s, all, target), note: 'already has the seat' }
  if (s.overruns[target]) return { ...view(s, all, target), note: 'its background task still runs past its turn' }
  const at = s.line.findIndex(e => e.session === target)
  if (at >= 0) s.line.unshift(...s.line.splice(at, 1))
  else s.nextUp = { session: target, until: now() + NEXT_UP_MS }
  log({ op: 'jump', session: target, waiting: at >= 0 })
  return view(normalize(s, all), all, target)
}

// One function per operation, each given the state, the live sessions, the caller's id, the arguments
// and the time; each returns what goes to stdout.
const OPS = {
  status: (s, all, id) => view(s, all, id),
  // args: id label [--tickets]. A caller that passes `--tickets` returns its ticket to `wait` and
  // `abandon`: a command of its that has to wait gets one, and its work seat in the linger, with
  // others waiting, gives them their turn first, as a renewed hold does: the new command joins the
  // back of the line. A command still running keeps the seat, and so does one granted the seat from
  // the line that has yet to start (see isSeatIdle). A hooks module loaded before tickets passes no
  // flag, so it gets neither: a ticket it never returns would keep its seat from ever yielding.
  claim(s, all, id, args, t) {
    if (s.overruns[id]) return { ...view(s, all, id), granted: false, overrun: s.overruns[id] }
    const label = args[1] || ''
    const usesTickets = args[2] === '--tickets'
    const isMine = Boolean(s.seat && s.seat.session === id)
    const isLingering = isMine && s.seat.kind === 'work' && isSeatIdle(s.seat)
    if (usesTickets && isLingering && othersWait(s, id)) {
      log({ op: 'seat-freed', session: id, reason: 'linger-yielded-to-line', heldMs: t - s.seat.since })
      s.seat = null
      const ticket = newTicket()
      s.line.push({ session: id, kind: 'work', label, since: t, tickets: [ticket] })
      return { ...view(normalize(s, all), all, id), granted: false, ticket }
    }
    if (isMine) {
      // Commands are counted on a seat of either kind, so a hold over them ends back as their work.
      s.seat.running = (s.seat.running || 0) + 1
      if (label && s.seat.kind === 'work') s.seat.label = label
      return { ...view(s, all, id), granted: true }
    }
    if (mayTakeFreeSeat(s, id)) {
      s.line = s.line.filter(e => e.session !== id)
      grant(s, { session: id, kind: 'work', label })
      s.seat.running = 1
      return { ...view(s, all, id), granted: true }
    }
    const ticket = usesTickets ? newTicket() : undefined
    enqueue(s, { session: id, kind: 'work', label, since: t, tickets: ticket ? [ticket] : [] })
    log({ op: 'queued', session: id, label })
    return { ...view(s, all, id), granted: false, ticket }
  },
  // args: id ticket. The waiter's step: the seat is ours once normalize handed it over, and the
  // command starts, whatever the seat's kind. A hold counts it only with a ticket, the one `abandon`
  // gives the count back with; a hooks module loaded before tickets sends none and is not counted there.
  poll(s, all, id, args) {
    beat(id)
    const isMine = Boolean(s.seat && s.seat.session === id)
    // An overrun keeps a session from ever being granted the seat, so its waiters leave the line
    // with the refusal a fresh claim gets instead of polling until Esc.
    if (!isMine && s.overruns[id]) {
      s.line = s.line.filter(e => e.session !== id)
      return { ...view(s, all, id), granted: false, overrun: s.overruns[id] }
    }
    removeUnstarted(s, id, args[1])
    if (isMine && (args[1] || s.seat.kind === 'work')) s.seat.running = (s.seat.running || 0) + 1
    return { ...view(s, all, id), granted: isMine }
  },
  // args: id [backgroundTaskId] [seatSince]. `seatSince` names the seat that counted the command, so a
  // command that outlived a seat lost at turn end leaves this session's later seat counted as it was.
  // A hooks module loaded before it passes none, and its `done` uncounts whatever seat it holds.
  done(s, all, id, args, t) {
    const isMine = Boolean(s.seat && s.seat.session === id)
    if (isMine && (!args[2] || String(s.seat.since) === args[2])) {
      s.seat.running = Math.max(0, (s.seat.running || 0) - 1)
      s.seat.lastHeavyEnd = t
    }
    if (args[1] && isMine) s.seat.tasks = [...(s.seat.tasks || []), args[1]]
    else if (args[1]) trackLateTask(s, id, args[1], t)
    return view(s, all, id)
  },
  // Only a task the seat still holds counts, whatever the seat's kind: a repeated notice must not restart
  // the linger. A task that outran its turn ends its session's overrun once it was the last one.
  taskdone(s, all, id, args, t) {
    if (s.seat && s.seat.session === id && s.seat.tasks && s.seat.tasks.includes(args[1])) {
      s.seat.tasks = s.seat.tasks.filter(x => x !== args[1])
      s.seat.lastHeavyEnd = t
      log({ op: 'task-done', session: id, task: args[1] })
    }
    const overrun = s.overruns[id]
    if (overrun && overrun.tasks.includes(args[1])) {
      overrun.tasks = overrun.tasks.filter(x => x !== args[1])
      if (overrun.tasks.length === 0) delete s.overruns[id]
      log({ op: 'overrun-task-done', session: id, task: args[1] })
    }
    return view(s, all, id)
  },
  leave(s, all, id) {
    if (s.line.some(e => e.session === id)) log({ op: 'left-line', session: id })
    s.line = s.line.filter(e => e.session !== id)
    if (s.nextUp && s.nextUp.session === id) s.nextUp = null
    return view(s, all, id)
  },
  // args: id ticket. A wait given up (Esc, or the waiter out of line): it leaves the line, its
  // command no longer waits to start, and a work seat it holds is freed. A wait only starts while
  // the seat is someone else's, so a seat this session holds now was granted during the wait, for
  // the command that will not run.
  abandon(s, all, id, args, t) {
    OPS.leave(s, all, id)
    const seat = s.seat && s.seat.session === id ? s.seat : null
    // A command whose `poll` already counted it on this seat gives the count back, since it will not run.
    const wasCounted = Boolean(args[1] && seat && !(seat.unstarted || []).includes(args[1]))
    if (wasCounted && seat.kind === 'hold') seat.running = Math.max(0, (seat.running || 0) - 1)
    removeUnstarted(s, id, args[1])
    if (seat && seat.kind === 'work') {
      log({ op: 'seat-freed', session: id, reason: 'abandoned', heldMs: t - s.seat.since })
      s.seat = null
    }
    return view(normalize(s, all), all, id)
  },
  // Done with the seat: frees it, and gives up a reservation for it too (an approved request or a
  // `next`), so an idle machine is not held for a session that has nothing to run. It also clears an
  // overrun whose tasks ended without a notice this session saw.
  release(s, all, id, args, t) {
    delete s.overruns[id]
    if (s.seat && s.seat.session === id) {
      log({ op: 'seat-freed', session: id, reason: 'released', heldMs: t - s.seat.since })
      s.seat = null
    }
    if (s.nextUp && s.nextUp.session === id) {
      log({ op: 'reservation-released', session: id })
      s.nextUp = null
    }
    return view(normalize(s, all), all, id)
  },
  // The tool's release: the seat, a reservation and the place in line, all in this one write, so a seat
  // freed by another session can never be granted to this one between giving up the seat and the line.
  // `freed` and `left` say what it gave up.
  drop(s, all, id, args, t) {
    const freed = Boolean(s.seat && s.seat.session === id)
    const left = s.line.some(e => e.session === id)
    const cleared = Boolean(s.overruns[id])
    OPS.leave(s, all, id)
    return { ...OPS.release(s, all, id, args, t), freed, left, cleared }
  },
  end(s, all, id, args, t) {
    delete s.overruns[id]
    s.line = s.line.filter(e => e.session !== id)
    if (s.nextUp && s.nextUp.session === id) s.nextUp = null
    if (s.seat && s.seat.session === id) {
      log({ op: 'seat-freed', session: id, reason: 'session-ended', heldMs: t - s.seat.since })
      s.seat = null
    }
    fs.rmSync(path.join(SESSIONS, `${id}.json`), { force: true })
    delete all[id]
    return view(normalize(s, all), all, id)
  },
  // args: id minutes reason. A hold covers one test or command, so it is capped, and a holder that holds
  // again while others wait gives them their turn first: its new hold joins the back of the line.
  hold(s, all, id, args, t) {
    if (s.overruns[id]) return { error: overrunError(s.overruns[id], 'hold') }
    const minutes = Math.min(MAX_HOLD_MINUTES, Math.max(1, Number(args[1]) || 0))
    const reason = args.slice(2).join(' ') || 'hold'
    const entry = { session: id, kind: 'hold', minutes, reason, label: reason, since: t }
    if (mayTakeFreeSeat(s, id)) {
      s.line = s.line.filter(e => e.session !== id)
      grant(s, entry)
    } else if (s.seat && s.seat.session === id && !(othersWait(s, id) && isSeatIdle(s.seat))) {
      // Nobody waits, or this session still runs work: the seat becomes the hold. With others waiting it
      // ends no later than the seat already would, so a hold never stretches a turn someone waits on.
      const asked = t + minutes * 60_000
      const until = othersWait(s, id) ? Math.min(asked, currentEnd(s.seat)) : asked
      s.seat = { ...s.seat, kind: 'hold', until, reason, label: reason }
    } else if (s.seat && s.seat.session === id) {
      log({ op: 'seat-freed', session: id, reason: 'hold-renewed-while-others-wait', heldMs: t - s.seat.since })
      s.seat = null
      s.line.push(entry)
      return view(normalize(s, all), all, id)
    } else enqueue(s, entry)
    return view(s, all, id)
  },
  // args: target (id, name or id prefix): front of the line, behind the seat holder.
  next(s, all, id, args) {
    const target = resolveTarget(all, args[0] || '')
    if (!target) return { error: `no single live session matches "${args[0]}"` }
    return jump(s, all, target)
  },
  // args: id reason...: a skip-the-line request every session shows until the person answers.
  ask(s, all, id, args, t) {
    const reason = args.slice(1).join(' ').trim()
    if (s.overruns[id]) return { error: overrunError(s.overruns[id], 'ask') }
    // Nobody ahead (the PC is free, or this session holds it): a card would ask about nothing.
    if (!isBehind(s, id)) return { error: 'nobody is ahead of this session: the PC is free for it' }
    s.requests = s.requests.filter(r => r.session !== id)
    s.requests.push({ session: id, name: all[id] ? all[id].name : id.slice(0, 8), reason, at: t, answer: null })
    log({ op: 'ask', session: id, reason })
    return view(s, all, id)
  },
  // args: requester approve|decline: answered from any session; approving jumps the requester.
  answer(s, all, id, args) {
    const r = s.requests.find(x => x.session === args[0] && !x.answer)
    if (!r) return { error: 'no open request from that session' }
    r.answer = args[1] === 'approve' ? 'approved' : 'declined'
    log({ op: 'answer', session: r.session, answer: r.answer })
    return r.answer === 'approved' ? jump(s, all, r.session) : view(s, all, r.session)
  },
  // args: id at. Marks the session's overrun as woken, so only the first caller per overrun wakes it,
  // across reloads of the hooks module. `first` says whether this call was that one.
  woke(s, all, id, args) {
    const overrun = s.overruns[id]
    const first = Boolean(overrun && !overrun.woken && overrun.at === Number(args[1]))
    if (first) overrun.woken = true
    return { ...view(s, all, id), first }
  },
  // The requester read its answer.
  ack(s, all, id) {
    s.requests = s.requests.filter(r => !(r.session === id && r.answer))
    return view(s, all, id)
  },
}

// One operation under the mutex. Returns what goes to stdout.
function apply(op, args) {
  const run = Object.hasOwn(OPS, op) ? OPS[op] : undefined
  if (!run) throw new Error(`unknown op ${op}`)
  const all = sessions()
  const s = normalize(readState(), all)
  const out = run(s, all, args[0], args, now())
  if (!owns()) throw new MutexLost('mutex lost')
  writeState(s)
  return out
}

function main() {
  const [op, ...args] = process.argv.slice(2)
  if (op === 'where') {
    // The hooks module has no Node: it asks here where the shared state lives and the timings in force.
    makeDirs()
    process.stdout.write(JSON.stringify({ dir: DIR, aliveMs: ALIVE_MS, lingerMs: LINGER_MS, turnMs: TURN_MS }) + '\n')
    return
  }
  if (op === 'wait') {
    // Blocks until the seat is ours (exit 0) or we left the line (exit 3). Killed on Esc.
    for (;;) {
      const out = locked('poll', args)
      if (out.granted) {
        process.stdout.write(JSON.stringify(out) + '\n')
        return
      }
      if (out.mine === 'none') {
        process.stdout.write(JSON.stringify(out) + '\n')
        process.exitCode = 3
        return
      }
      sleep(WAIT_POLL_MS)
    }
  }
  process.stdout.write(JSON.stringify(locked(op, args)) + '\n')
}

module.exports = { lock, unlock, locked, owns, MUTEX }

if (require.main === module) {
  try {
    main()
  } catch (err) {
    process.stdout.write(JSON.stringify({ error: String(err && err.message) }) + '\n')
    process.exitCode = 1
  }
}
