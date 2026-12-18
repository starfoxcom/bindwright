// Run: node --test test-helper/pcctl.spec.cjs
'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawn } = require('child_process')

const PCCTL = path.join(__dirname, '..', 'bin', 'pcctl.cjs')

function sandbox(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-pc-'))
  fs.mkdirSync(path.join(dir, 'sessions'))
  const fullEnv = { ...process.env, SHARED_PC_DIR: dir, SHARED_PC_POLL_MS: '50', ...env }
  const register = (id, name = id, lastBeat = Date.now()) =>
    fs.writeFileSync(path.join(dir, 'sessions', `${id}.json`), JSON.stringify({ id, name, project: 'p', lastBeat }))
  const run = (...args) =>
    JSON.parse(execFileSync(process.execPath, [PCCTL, ...args], { env: fullEnv, encoding: 'utf8' }))
  const runAsync = (...args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [PCCTL, ...args], { env: fullEnv })
      let out = ''
      child.stdout.on('data', d => (out += d))
      child.on('error', reject)
      child.on('close', code => resolve({ code, out: out.trim() ? JSON.parse(out) : null }))
    })
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))
  return { dir, register, run, runAsync, state }
}

test('ten simultaneous claims: exactly one seat, nine in line, no duplicates', async () => {
  const sb = sandbox()
  const ids = Array.from({ length: 10 }, (_, i) => `s${i}`)
  ids.forEach(id => sb.register(id))
  const results = await Promise.all(ids.map(id => sb.runAsync('claim', id, 'build', '--tickets')))
  assert.strictEqual(results.filter(r => r.out.granted).length, 1)
  const s = sb.state()
  assert.strictEqual(s.line.length, 9)
  assert.strictEqual(new Set(s.line.map(e => e.session)).size, 9)
  assert.ok(!s.line.some(e => e.session === s.seat.session))
})

test('a claim waits out a mutex that keeps changing hands past ten seconds, and is recorded', async () => {
  const sb = sandbox()
  sb.register('a')
  // Holders that hand the mutex on every 400 ms for 12 s: never stale, never free.
  const churn = `
    const fs = require('fs'), path = require('path')
    const mutex = path.join(process.argv[1], '.mutex')
    fs.mkdirSync(mutex)
    console.log('held')
    const end = Date.now() + 12000
    for (let i = 0; Date.now() < end; i++) {
      fs.writeFileSync(path.join(mutex, 'owner'), 'holder-' + i)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
    }
    fs.rmSync(mutex, { recursive: true, force: true })
  `
  const holder = spawn(process.execPath, ['-e', churn, sb.dir])
  const holderDone = new Promise(resolve => holder.on('close', resolve))
  // The claim starts only once the holder has the mutex, however slowly each process starts.
  await new Promise(resolve => holder.stdout.once('data', resolve))
  const claim = await sb.runAsync('claim', 'a', 'build', '--tickets')
  await holderDone
  assert.strictEqual(claim.code, 0)
  assert.ok(claim.out.granted)
  assert.strictEqual(sb.state().seat.session, 'a')
})

test('a fresh install: asking where the state lives makes the folders the heartbeats are written in', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shared-pc-')), 'not-made-yet')
  const env = { ...process.env, SHARED_PC_DIR: dir }
  const where = JSON.parse(execFileSync(process.execPath, [PCCTL, 'where'], { env, encoding: 'utf8' }))
  assert.strictEqual(where.dir, dir)
  assert.ok(fs.statSync(path.join(dir, 'sessions')).isDirectory())
  // Any change made first, before `where`, makes them too.
  fs.rmSync(dir, { recursive: true, force: true })
  execFileSync(process.execPath, [PCCTL, 'release', 'a'], { env, encoding: 'utf8' })
  assert.ok(fs.statSync(path.join(dir, 'sessions')).isDirectory())
})

test('a wait given up after its seat was granted frees the seat for the next in line', () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  assert.ok(sb.run('claim', 'a', 'build', '--tickets').granted)
  sb.run('claim', 'b', 'test', '--tickets')
  sb.run('claim', 'c', 'run', '--tickets')
  sb.run('done', 'a')
  sb.run('release', 'a')
  // b's waiter took the seat, then the person pressed Esc before the command ran.
  assert.ok(sb.run('poll', 'b').granted)
  sb.run('abandon', 'b')
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'c')
  assert.deepStrictEqual(s.line, [])
  // Given up while still in line: only the line changes.
  sb.register('d')
  sb.run('claim', 'd', 'x', '--tickets')
  sb.run('abandon', 'd')
  assert.strictEqual(sb.state().seat.session, 'c')
  assert.deepStrictEqual(sb.state().line, [])
})

test('release hands the seat to the front of the line', () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  assert.ok(sb.run('claim', 'a', 'build', '--tickets').granted)
  assert.strictEqual(sb.run('claim', 'b', 'test', '--tickets').position, 1)
  assert.strictEqual(sb.run('claim', 'c', 'run', '--tickets').position, 2)
  sb.run('done', 'a')
  sb.run('release', 'a')
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'b')
  assert.deepStrictEqual(
    s.line.map(e => e.session),
    ['c'],
  )
})

test('release also gives up a reservation, so the free seat goes to whoever claims it', () => {
  const sb = sandbox()
  ;['b', 'c'].forEach(id => sb.register(id))
  // Sent to the front of the line on an idle machine, a session holds a reservation for the next seat.
  sb.run('next', 'b')
  assert.strictEqual(sb.state().nextUp.session, 'b')
  sb.run('release', 'b')
  assert.strictEqual(sb.state().nextUp, null)
  assert.ok(sb.run('claim', 'c', 'build', '--tickets').granted)
  // Another session's release leaves a reservation alone.
  sb.run('done', 'c')
  sb.run('next', 'b')
  sb.run('release', 'c')
  assert.strictEqual(sb.state().nextUp.session, 'b')
})

test('a dead holder loses the seat and dead waiters leave the line', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.register('c')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('claim', 'c', 'x', '--tickets')
  sb.register('c', 'c', Date.now() - 60_000)
  sb.register('a', 'a', Date.now() - 60_000)
  const out = sb.run('claim', 'b', 'test', '--tickets')
  assert.ok(out.granted)
  assert.strictEqual(sb.state().line.length, 0)
})

test('the seat lingers after a command, then passes on', async () => {
  const sb = sandbox({ SHARED_PC_LINGER_MS: '300' })
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('done', 'a')
  const reuse = sb.run('claim', 'a', 'test', '--tickets')
  assert.ok(reuse.granted, 'a reuses its seat inside the linger')
  sb.run('done', 'a')
  assert.strictEqual(sb.run('claim', 'b', 'x', '--tickets').granted, false)
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
})

test('a command in the linger while another session waits gives it the seat first', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'bench 1', '--tickets')
  sb.run('done', 'a')
  sb.run('claim', 'b', 'test', '--tickets')
  assert.strictEqual(sb.run('claim', 'a', 'bench 2', '--tickets').granted, false)
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'b')
  assert.deepStrictEqual(s.line.map(e => e.session), ['a'])
})

test('a seat just granted from the line stays with its session before its waiter has run anything', () => {
  const sb = sandbox()
  for (const id of ['a', 'b', 'c']) sb.register(id)
  sb.run('claim', 'b', 'build', '--tickets')
  sb.run('claim', 'a', 'test', '--tickets')
  sb.run('claim', 'c', 'test', '--tickets')
  sb.run('release', 'b')
  assert.ok(sb.run('claim', 'a', 'lint', '--tickets').granted)
  assert.strictEqual(sb.state().seat.session, 'a')
})

test('a seat granted to two waiting commands stays while the second has yet to start', () => {
  const sb = sandbox()
  for (const id of ['a', 'b', 'c']) sb.register(id)
  sb.run('claim', 'b', 'build', '--tickets')
  const { ticket } = sb.run('claim', 'a', 'test 1', '--tickets')
  sb.run('claim', 'a', 'test 2', '--tickets')
  sb.run('claim', 'c', 'test', '--tickets')
  sb.run('release', 'b')
  assert.ok(sb.run('poll', 'a', ticket).granted)
  sb.run('done', 'a')
  assert.ok(sb.run('claim', 'a', 'lint', '--tickets').granted)
  assert.strictEqual(sb.state().seat.session, 'a')
})

test('a second command while the first still runs keeps the seat, even with others waiting', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('claim', 'b', 'test', '--tickets')
  assert.ok(sb.run('claim', 'a', 'lint', '--tickets').granted)
  assert.strictEqual(sb.state().seat.session, 'a')
})

test('a background task keeps the seat until it is done', async () => {
  const sb = sandbox({ SHARED_PC_LINGER_MS: '100' })
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('done', 'a', 'task-1')
  await new Promise(r => setTimeout(r, 200))
  assert.strictEqual(sb.run('claim', 'b', 'x', '--tickets').granted, false)
  sb.run('taskdone', 'a', 'task-1')
  await new Promise(r => setTimeout(r, 200))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
})

test('a repeated task notice does not restart the linger', async () => {
  // Timed from the seat's own end stamp, with about three seconds of slack
  // either side: each pcctl run is a fresh Node process, which a busy CI runner
  // can take past a second to start.
  const linger = 6000
  const sb = sandbox({ SHARED_PC_LINGER_MS: String(linger) })
  const until = t => new Promise(r => setTimeout(r, Math.max(0, t - Date.now())))
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('done', 'a', 'task-1')
  sb.run('taskdone', 'a', 'task-1')
  const endedAt = sb.state().seat.lastHeavyEnd
  await until(endedAt + linger / 2)
  sb.run('taskdone', 'a', 'task-1')
  assert.strictEqual(sb.state().seat.lastHeavyEnd, endedAt)
  // Past the first linger, still inside the one a restart would have begun.
  await until(endedAt + linger + 200)
  assert.strictEqual(sb.run('status', 'b').seat, null)
})

test('past its turn the seat stays while nobody waits, then passes at once, a command still running', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'build', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  assert.ok(sb.run('claim', 'a', 'test', '--tickets').granted, 'nobody waits: the seat stays')
  assert.strictEqual(sb.run('claim', 'b', 'x', '--tickets').granted, false)
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  assert.deepStrictEqual(sb.state().overruns, {}, 'foreground commands leave no overrun')
})

test('a background task past its turn: the seat passes, and its heavy work is refused until it ends', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('done', 'a', 'task-1')
  sb.run('claim', 'b', 'test', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  const refused = sb.run('claim', 'a', 'bench 2', '--tickets')
  assert.strictEqual(refused.granted, false)
  assert.deepStrictEqual(refused.overrun.tasks, ['task-1'])
  assert.deepStrictEqual(sb.state().line, [], 'a refused claim does not queue')
  assert.match(sb.run('hold', 'a', '5', 'timing').error, /task-1 still runs/)
  sb.run('taskdone', 'a', 'task-1')
  assert.strictEqual(sb.run('claim', 'a', 'bench 2', '--tickets').mine, 'line')
})

test('releasing the PC clears an overrun whose task ended unseen', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('done', 'a', 'task-1')
  sb.run('claim', 'b', 'test', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  sb.run('status', 'b')
  assert.strictEqual(sb.run('drop', 'a').cleared, true)
  assert.strictEqual(sb.run('claim', 'a', 'bench 2', '--tickets').overrun, undefined)
})

test('a hold asked while others wait never stretches the turn they wait on', async () => {
  // Long enough for the four calls before the hold to finish inside the turn on a slow runner.
  const sb = sandbox({ SHARED_PC_TURN_MS: '3000' })
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('done', 'a', 'task-1')
  sb.run('claim', 'b', 'test', '--tickets')
  sb.run('hold', 'a', '15', 'timing')
  const { seat } = sb.state()
  assert.ok(seat.until <= seat.turnEnds, 'the hold ends with the turn')
  await new Promise(r => setTimeout(r, seat.turnEnds - Date.now() + 100))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  assert.deepStrictEqual(sb.state().overruns.a.tasks, ['task-1'])
})

test('a task that ends during a hold leaves it, and a hold over running work ends back as that work', () => {
  const sb = sandbox()
  sb.register('a')
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('done', 'a', 'task-1')
  sb.run('done', 'a', 'task-2')
  sb.run('hold', 'a', '1', 'timing')
  sb.run('taskdone', 'a', 'task-1')
  const s = sb.state()
  assert.deepStrictEqual(s.seat.tasks, ['task-2'])
  s.seat.until = Date.now() - 1
  fs.writeFileSync(path.join(sb.dir, 'state.json'), JSON.stringify(s))
  const { seat } = sb.run('status', 'a')
  assert.strictEqual(seat.kind, 'work')
  assert.deepStrictEqual(seat.tasks, ['task-2'])
})

test('a background task started after its seat passed is refused like one the seat held, once woken', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('claim', 'b', 'test', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  sb.run('done', 'a', 'task-9')
  const { at } = sb.state().overruns.a
  assert.strictEqual(sb.run('claim', 'a', 'bench 2', '--tickets').granted, false)
  assert.match(sb.run('next', 'a').note, /past its turn/)
  assert.strictEqual(sb.state().nextUp, null, 'an overrun session takes no reservation')
  assert.strictEqual(sb.run('woke', 'a', String(at)).first, true)
  assert.strictEqual(sb.run('woke', 'a', String(at)).first, false, 'a reloaded module does not wake it again')
})

test('a hold over a running command counts it, so the seat goes free once both end', () => {
  const sb = sandbox()
  sb.register('a')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('hold', 'a', '1', 'timing')
  sb.run('done', 'a')
  const s = sb.state()
  assert.strictEqual(s.seat.running, 0)
  s.seat.until = Date.now() - 1
  fs.writeFileSync(path.join(sb.dir, 'state.json'), JSON.stringify(s))
  assert.strictEqual(sb.run('status', 'a').seat, null)
})

test('a session whose late task runs off the seat keeps its place in line, and the seat goes past it', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('claim', 'b', 'test', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  // b's turn is made long, so a's next steps run inside it however slow each helper spawn is.
  const longTurn = sb.state()
  longTurn.seat.turnEnds = Date.now() + 60_000
  fs.writeFileSync(path.join(sb.dir, 'state.json'), JSON.stringify(longTurn))
  sb.run('claim', 'a', 'bench 2', '--tickets')
  sb.run('done', 'a', 'task-9')
  assert.strictEqual(sb.state().overruns.a.reason, 'late')
  sb.run('claim', 'c', 'build', '--tickets')
  sb.run('release', 'b')
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'c')
  assert.deepStrictEqual(s.line.map(e => e.session), ['a'])
})

test('a waiter whose session runs past its turn leaves the line with the refusal, never polls until Esc', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  ;['a', 'b'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('claim', 'b', 'test', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  const longTurn = sb.state()
  longTurn.seat.turnEnds = Date.now() + 60_000
  fs.writeFileSync(path.join(sb.dir, 'state.json'), JSON.stringify(longTurn))
  const { ticket } = sb.run('claim', 'a', 'bench 2', '--tickets')
  sb.run('done', 'a', 'task-9')
  const polled = sb.run('poll', 'a', ticket)
  assert.strictEqual(polled.granted, false)
  assert.strictEqual(polled.overrun.reason, 'late')
  assert.strictEqual(polled.mine, 'none')
  assert.deepStrictEqual(sb.state().line, [])
})

test('a background task started after its seat passed takes the PC when it is free', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('claim', 'b', 'test', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  sb.run('status', 'b')
  sb.run('release', 'b')
  sb.run('done', 'a', 'task-9')
  const { seat, overruns } = sb.state()
  assert.strictEqual(seat.session, 'a')
  assert.deepStrictEqual(seat.tasks, ['task-9'])
  assert.deepStrictEqual(overruns, {})
})

test('a hold taken while nobody waited keeps its own end past the turn', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  sb.register('a')
  sb.register('b')
  sb.run('hold', 'a', '1', 'timing')
  await new Promise(r => setTimeout(r, 400))
  sb.run('claim', 'b', 'test', '--tickets')
  assert.strictEqual(sb.run('status', 'b').seat.session, 'a')
})

test('a jump moves a waiting session to the front, behind the holder', () => {
  const sb = sandbox()
  ;['a', 'b', 'c', 'd'].forEach(id => sb.register(id, `name-${id}`))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('claim', 'c', 'x', '--tickets')
  sb.run('claim', 'd', 'x', '--tickets')
  sb.run('next', 'name-d')
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'a')
  assert.deepStrictEqual(
    s.line.map(e => e.session),
    ['d', 'b', 'c'],
  )
})

test('a jump for a session not waiting yet reserves the next seat for it', () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('next', 'c')
  sb.run('done', 'a')
  sb.run('release', 'a')
  assert.strictEqual(sb.state().seat, null, 'b does not take the seat while c holds the reservation')
  assert.ok(sb.run('claim', 'c', 'x', '--tickets').granted)
  assert.deepStrictEqual(
    sb.state().line.map(e => e.session),
    ['b'],
  )
})

test('a hold blocks other sessions until it ends', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.run('hold', 'a', '5', 'GPU timing')
  const s = sb.state()
  assert.strictEqual(s.seat.kind, 'hold')
  assert.strictEqual(s.seat.reason, 'GPU timing')
  assert.strictEqual(sb.run('claim', 'b', 'x', '--tickets').granted, false)
  sb.run('release', 'a')
  assert.strictEqual(sb.state().seat.session, 'b')
})

test('a hold lasts at most 15 minutes, whatever it asks for', () => {
  const sb = sandbox()
  sb.register('a')
  sb.run('hold', 'a', '60', 'batch')
  const { seat } = sb.state()
  assert.ok(seat.until - seat.since <= 15 * 60_000, `held for ${(seat.until - seat.since) / 60_000} min`)
})

test('holding again while another session waits gives it the seat first', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.run('hold', 'a', '5', 'flight 1')
  sb.run('claim', 'b', 'build', '--tickets')
  sb.run('hold', 'a', '5', 'flight 2')
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'b')
  assert.deepStrictEqual(s.line.map(e => e.session), ['a'])
})

for (const waiterEnd of ['starts', 'gives up']) {
  test(`a hold taken before the granted waiter ${waiterEnd} still yields when held again`, () => {
    const sb = sandbox()
    for (const id of ['a', 'b', 'c']) sb.register(id)
    sb.run('claim', 'b', 'build', '--tickets')
    const { ticket } = sb.run('claim', 'a', 'test', '--tickets')
    sb.run('claim', 'c', 'test', '--tickets')
    sb.run('release', 'b')
    sb.run('hold', 'a', '1', 'flight 1')
    sb.run(waiterEnd === 'starts' ? 'poll' : 'abandon', 'a', ticket)
    // A command that started runs on the seat whatever its kind; once it ends the seat runs nothing.
    if (waiterEnd === 'starts') sb.run('done', 'a')
    sb.run('hold', 'a', '1', 'flight 2')
    const s = sb.state()
    assert.strictEqual(s.seat.session, 'c')
    assert.deepStrictEqual(s.line.map(e => e.session), ['a'])
  })
}

test('a command given up after its hold seat counted it leaves nothing running, so the hold ends free', () => {
  const sb = sandbox()
  for (const id of ['a', 'b']) sb.register(id)
  sb.run('claim', 'b', 'build', '--tickets')
  const { ticket } = sb.run('claim', 'a', 'test', '--tickets')
  sb.run('hold', 'a', '1', 'flight')
  sb.run('release', 'b')
  assert.ok(sb.run('poll', 'a', ticket).granted)
  sb.run('abandon', 'a', ticket)
  const s = sb.state()
  assert.strictEqual(s.seat.running, 0)
  s.seat.until = Date.now() - 1
  fs.writeFileSync(path.join(sb.dir, 'state.json'), JSON.stringify(s))
  assert.strictEqual(sb.run('status', 'a').seat, null)
})

test('a late task of a session already running off its turn joins that overrun, never a free seat', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  for (const id of ['a', 'b']) sb.register(id)
  sb.run('claim', 'a', 'bench', '--tickets')
  sb.run('done', 'a', 'task-1')
  sb.run('claim', 'b', 'test', '--tickets')
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  sb.run('release', 'b')
  sb.run('done', 'a', 'task-2')
  const s = sb.state()
  assert.strictEqual(s.seat, null)
  assert.deepStrictEqual(s.overruns.a.tasks, ['task-1', 'task-2'])
  assert.match(sb.run('ask', 'a', 'please').error, /then ask again$/)
})

test('a command given up after a ticketless wait ends its hold on time', () => {
  const sb = sandbox()
  for (const id of ['a', 'b']) sb.register(id)
  sb.run('claim', 'b', 'test')
  sb.run('claim', 'a', 'build')
  sb.run('hold', 'a', '1', 'bench')
  sb.run('release', 'b')
  sb.run('poll', 'a')
  sb.run('abandon', 'a')
  const seat = sb.state().seat
  assert.strictEqual(seat.kind, 'hold')
  assert.strictEqual(seat.running || 0, 0)
})

test('a command that outlived a seat lost at turn end leaves the session\'s later seat counted', async () => {
  const sb = sandbox({ SHARED_PC_TURN_MS: '300' })
  for (const id of ['a', 'b']) sb.register(id)
  sb.run('claim', 'a', 'long build')
  const lost = String(sb.state().seat.since)
  sb.run('claim', 'b', 'test')
  await new Promise(r => setTimeout(r, 400))
  assert.strictEqual(sb.run('status', 'b').mine, 'seat')
  sb.run('release', 'b')
  sb.run('claim', 'a', 'second command')
  const later = String(sb.state().seat.since)
  sb.run('done', 'a', '', lost)
  assert.strictEqual(sb.state().seat.running, 1)
  sb.run('done', 'a', '', later)
  assert.strictEqual(sb.state().seat.running, 0)
})

test('a hooks module loaded before tickets still yields a renewed hold to the line', () => {
  const sb = sandbox()
  for (const id of ['a', 'b', 'c']) sb.register(id)
  sb.run('hold', 'b', '5', 'flight')
  sb.run('claim', 'a', 'test')
  sb.run('release', 'b')
  assert.ok(sb.run('poll', 'a').granted)
  sb.run('done', 'a')
  sb.run('claim', 'c', 'test', '--tickets')
  sb.run('hold', 'a', '1', 'flight')
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'c')
  assert.deepStrictEqual(s.line.map(e => e.session), ['a'])
})

test('a waiter giving up after it started keeps the seat for the command still to start', () => {
  const sb = sandbox()
  for (const id of ['a', 'b', 'c']) sb.register(id)
  sb.run('claim', 'b', 'build', '--tickets')
  const { ticket } = sb.run('claim', 'a', 'test 1', '--tickets')
  sb.run('claim', 'a', 'test 2', '--tickets')
  sb.run('claim', 'c', 'test', '--tickets')
  sb.run('release', 'b')
  sb.run('hold', 'a', '1', 'flight 1')
  assert.ok(sb.run('poll', 'a', ticket).granted)
  sb.run('abandon', 'a', ticket)
  sb.run('hold', 'a', '1', 'flight 2')
  assert.strictEqual(sb.state().seat.session, 'a')
})

test('a hold while this session still runs heavy work keeps the seat, even with others waiting', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('claim', 'b', 'build', '--tickets')
  sb.run('hold', 'a', '5', 'timing')
  assert.strictEqual(sb.state().seat.kind, 'hold')
  sb.run('hold', 'a', '5', 'timing again')
  assert.strictEqual(sb.state().seat.session, 'a')
})

test('a hold, and a second one, while a background task runs keep the seat with others waiting', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'build', '--tickets')
  sb.run('done', 'a', 'bg1')
  sb.run('claim', 'b', 'build', '--tickets')
  sb.run('hold', 'a', '5', 'timing 1')
  assert.strictEqual(sb.state().seat.session, 'a')
  sb.run('hold', 'a', '5', 'timing 2')
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'a')
  assert.deepStrictEqual(s.line.map(e => e.session), ['b'])
})

test('holding again with nobody waiting extends the hold', () => {
  const sb = sandbox()
  sb.register('a')
  sb.run('hold', 'a', '1', 'flight 1')
  const before = sb.state().seat.until
  sb.run('hold', 'a', '5', 'flight 2')
  const { seat } = sb.state()
  assert.strictEqual(seat.session, 'a')
  assert.ok(seat.until > before)
})

test('wait returns once the seat is ours, and exits 3 after leaving the line', async () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('claim', 'c', 'x', '--tickets')
  const waitingB = sb.runAsync('wait', 'b')
  const waitingC = sb.runAsync('wait', 'c')
  await new Promise(r => setTimeout(r, 150))
  sb.run('leave', 'c')
  sb.run('done', 'a')
  sb.run('release', 'a')
  const b = await waitingB
  const c = await waitingC
  assert.strictEqual(b.code, 0)
  assert.ok(b.out.granted)
  assert.strictEqual(c.code, 3)
})

test('a skip request is shared, answered from another session, and cleared on ack', () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id, `name-${id}`))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('claim', 'c', 'x', '--tickets')
  sb.run('ask', 'c', 'window', 'closing')
  const asked = sb.run('status', 'b').requests
  assert.deepStrictEqual(
    asked.map(r => [r.session, r.name, r.reason, r.answer]),
    [['c', 'name-c', 'window closing', null]],
  )
  sb.run('answer', 'c', 'approve')
  const s = sb.state()
  assert.deepStrictEqual(
    s.line.map(e => e.session),
    ['c', 'b'],
  )
  assert.strictEqual(s.requests[0].answer, 'approved')
  assert.ok(sb.run('answer', 'c', 'decline').error, 'an answered request cannot be answered again')
  sb.run('ack', 'c')
  assert.strictEqual(sb.state().requests.length, 0)
})

test('a declined request keeps the line as it was', () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('claim', 'c', 'x', '--tickets')
  sb.run('ask', 'c', 'please')
  sb.run('answer', 'c', 'decline')
  assert.deepStrictEqual(
    sb.state().line.map(e => e.session),
    ['b', 'c'],
  )
  assert.strictEqual(sb.state().requests[0].answer, 'declined')
})

test('an open request ends when its session dies or gets the seat anyway', () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('ask', 'b', 'please')
  sb.run('ask', 'c', 'me too')
  sb.register('c', 'c', Date.now() - 60_000)
  sb.run('done', 'a')
  sb.run('release', 'a')
  assert.strictEqual(sb.state().seat.session, 'b')
  assert.strictEqual(sb.run('status', 'a').requests.length, 0)
})

test('a request ends in the same write that hands its session the seat', () => {
  const sb = sandbox()
  ;['a', 'b'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('ask', 'b', 'please')
  sb.run('done', 'a')
  sb.run('release', 'a')
  // Read straight from the file: no later command may be needed to sweep it.
  const s = sb.state()
  assert.strictEqual(s.seat.session, 'b')
  assert.deepStrictEqual(s.requests, [])
})

test('drop gives up the seat, a reservation and the place in line in one write, and says which', () => {
  const sb = sandbox()
  ;['a', 'b', 'c'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('claim', 'c', 'x', '--tickets')
  const left = sb.run('drop', 'c')
  assert.deepStrictEqual([left.freed, left.left, left.mine], [false, true, 'none'])
  assert.deepStrictEqual(sb.state().line.map(e => e.session), ['b'])
  sb.run('done', 'a')
  const freed = sb.run('drop', 'a')
  assert.deepStrictEqual([freed.freed, freed.left], [true, false])
  assert.strictEqual(sb.state().seat.session, 'b')
  const none = sb.run('drop', 'a')
  assert.deepStrictEqual([none.freed, none.left], [false, false])
})

test('a stale mutex left by a crash is broken', () => {
  const sb = sandbox()
  sb.register('a')
  const mutex = path.join(sb.dir, '.mutex')
  fs.mkdirSync(mutex)
  const old = (Date.now() - 10_000) / 1000
  fs.utimesSync(mutex, old, old)
  assert.ok(sb.run('claim', 'a', 'x', '--tickets').granted)
  assert.ok(!fs.existsSync(mutex))
})

// Two writers in one process: each `require` of a fresh module copy is its own writer.
function writer(dir) {
  const saved = process.env.SHARED_PC_DIR
  process.env.SHARED_PC_DIR = dir
  delete require.cache[require.resolve(PCCTL)]
  try {
    return require(PCCTL)
  } finally {
    if (saved === undefined) delete process.env.SHARED_PC_DIR
    else process.env.SHARED_PC_DIR = saved
  }
}

test("a writer whose stale mutex was broken never removes the next writer's mutex", () => {
  const sb = sandbox()
  const a = writer(sb.dir)
  const b = writer(sb.dir)
  a.lock()
  // A stalls past the stale limit while holding the mutex.
  const old = (Date.now() - 10_000) / 1000
  fs.utimesSync(path.join(a.MUTEX, 'owner'), old, old)
  b.lock()
  assert.ok(b.owns(), 'b broke the stale mutex and holds its own')
  assert.ok(!a.owns(), 'a sees it lost the mutex, so it writes nothing')
  a.unlock()
  assert.ok(fs.existsSync(b.MUTEX), "a's unlock leaves b's mutex in place")
  assert.ok(b.owns())
  assert.throws(() => fs.mkdirSync(b.MUTEX), /EEXIST/, 'a third writer still waits')
  b.unlock()
  assert.ok(!fs.existsSync(b.MUTEX))
})

// Runs `before` once, ahead of the first call of `fs[name]` that `match` accepts.
function once(name, match, before) {
  const real = fs[name]
  fs[name] = (...args) => {
    if (match(...args)) {
      fs[name] = real
      before()
    }
    return real(...args)
  }
  return () => (fs[name] = real)
}

test('a newcomer whose unstamped mutex a breaker moves aside takes it again', () => {
  const sb = sandbox()
  const b = writer(sb.dir)
  const owner = path.join(b.MUTEX, 'owner')
  // A breaker that judged an earlier holder stale renames the folder right after b made it.
  const restore = once(
    'writeFileSync',
    file => file === owner,
    () => fs.renameSync(b.MUTEX, `${b.MUTEX}.stale-${Date.now()}-1`),
  )
  try {
    b.lock()
  } finally {
    restore()
  }
  assert.ok(b.owns(), 'b took the mutex again instead of failing')
  b.unlock()
})

test('a newcomer never stamps over a folder another writer stamped first', () => {
  const sb = sandbox()
  const b = writer(sb.dir)
  const owner = path.join(b.MUTEX, 'owner')
  // b's folder was moved aside and another writer's took the path and was stamped (here already stale,
  // so b can break it and finish) before b's own stamp lands.
  const restore = once(
    'writeFileSync',
    file => file === owner,
    () => {
      fs.writeFileSync(owner, 'other-writer')
      const old = (Date.now() - 10_000) / 1000
      fs.utimesSync(owner, old, old)
    },
  )
  try {
    b.lock()
  } finally {
    restore()
  }
  assert.ok(b.owns())
  const asides = fs.readdirSync(sb.dir).filter(name => name.startsWith('.mutex.stale-'))
  const owners = asides.map(name => fs.readFileSync(path.join(sb.dir, name, 'owner'), 'utf8'))
  assert.deepStrictEqual(owners, ['other-writer'], "b took a fresh folder, never the other writer's stamp")
  b.unlock()
})

test("a breaker never hands back a newcomer's unstamped mutex", () => {
  const sb = sandbox()
  const a = writer(sb.dir)
  const b = writer(sb.dir)
  a.lock()
  const old = (Date.now() - 10_000) / 1000
  fs.utimesSync(path.join(a.MUTEX, 'owner'), old, old)
  // Between b's stale judgment and its rename, a finishes and a newcomer makes the folder, unstamped.
  const restore = once(
    'renameSync',
    (from, to) => from === b.MUTEX && String(to).includes('.stale-'),
    () => {
      fs.rmSync(a.MUTEX, { recursive: true, force: true })
      fs.mkdirSync(a.MUTEX)
    },
  )
  const started = Date.now()
  try {
    b.lock()
  } finally {
    restore()
  }
  assert.ok(Date.now() - started < 2_000, 'b did not wait out an orphaned folder')
  assert.ok(b.owns())
  b.unlock()
})

test('a fresh mutex is never broken', () => {
  const sb = sandbox()
  const a = writer(sb.dir)
  a.lock()
  const out = sb.runAsync('status', 'x')
  return new Promise(r => setTimeout(r, 300)).then(async () => {
    assert.ok(a.owns(), 'the waiting writer did not take a live mutex')
    a.unlock()
    const done = await out
    assert.strictEqual(done.code, 0)
  })
})

test('session end frees the seat and removes the registry file', () => {
  const sb = sandbox()
  sb.register('a')
  sb.register('b')
  sb.run('claim', 'a', 'x', '--tickets')
  sb.run('claim', 'b', 'x', '--tickets')
  sb.run('end', 'a')
  assert.strictEqual(sb.state().seat.session, 'b')
  assert.ok(!fs.existsSync(path.join(sb.dir, 'sessions', 'a.json')))
})

test('a request with nobody ahead is refused and shows no card', () => {
  const sb = sandbox()
  ;['a', 'b'].forEach(id => sb.register(id))
  assert.ok(sb.run('ask', 'b', 'please').error, 'the PC is free: nothing to ask')
  sb.run('claim', 'a', 'x', '--tickets')
  assert.ok(sb.run('ask', 'a', 'please').error, 'the seat holder has nobody ahead')
  assert.deepStrictEqual(sb.state().requests, [])
})

test('an open request ends when the PC goes free with nobody ahead of its session', () => {
  const sb = sandbox()
  ;['a', 'b'].forEach(id => sb.register(id))
  sb.run('claim', 'a', 'x', '--tickets')
  // b asks without waiting in line: when a lets go, the seat is free and the card has nothing to ask.
  sb.run('ask', 'b', 'please')
  assert.strictEqual(sb.state().requests.length, 1)
  sb.run('done', 'a')
  sb.run('release', 'a')
  const s = sb.state()
  assert.strictEqual(s.seat, null)
  assert.deepStrictEqual(s.requests, [])
})

test('a request ends once its session holds the seat or the reservation, whoever still waits', () => {
  // The asker gets the seat with another session still in line.
  const held = sandbox()
  ;['a', 'b', 'c'].forEach(id => held.register(id))
  ;['a', 'b', 'c'].forEach(id => held.run('claim', id, 'x', '--tickets'))
  held.run('ask', 'b', 'please')
  held.run('done', 'a')
  held.run('release', 'a')
  assert.strictEqual(held.state().seat.session, 'b')
  assert.deepStrictEqual(held.state().requests, [])
  // The seat holder asked, then another session was given the reservation after it.
  const reserved = sandbox()
  ;['a', 'b', 'c'].forEach(id => reserved.register(id))
  reserved.run('claim', 'c', 'x', '--tickets')
  reserved.run('claim', 'a', 'x', '--tickets')
  reserved.run('ask', 'a', 'please')
  reserved.run('done', 'c')
  reserved.run('release', 'c')
  reserved.run('next', 'b')
  assert.strictEqual(reserved.state().seat.session, 'a')
  assert.deepStrictEqual(reserved.state().requests, [])
})

test('the seat holder and the reservation holder have nobody ahead, whoever waits in line', () => {
  const holder = sandbox()
  ;['a', 'b'].forEach(id => holder.register(id))
  holder.run('claim', 'a', 'x', '--tickets')
  holder.run('claim', 'b', 'x', '--tickets')
  assert.ok(holder.run('ask', 'a', 'please').error, 'the seat holder has nobody ahead')
  const reserved = sandbox()
  ;['a', 'b', 'c'].forEach(id => reserved.register(id))
  reserved.run('claim', 'c', 'x', '--tickets')
  reserved.run('claim', 'a', 'x', '--tickets')
  reserved.run('next', 'b')
  reserved.run('done', 'c')
  reserved.run('release', 'c')
  assert.strictEqual(reserved.state().seat, null)
  assert.ok(reserved.run('ask', 'b', 'please').error, 'the reservation holder may take the seat now')
})
