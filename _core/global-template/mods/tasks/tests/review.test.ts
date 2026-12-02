import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

type Answer = { deny?: string; context?: string[] }

// Just enough engine for the task list to save and for shell and edit calls to answer. `offered` is the
// session's tool list; `git.head` is the repo's HEAD, which every shell call moves as a commit does,
// unless `git.isCommitFailing`.
function world(
  on: On,
  offered = ['TaskCreate', 'TaskUpdate', 'Bash'],
  git = { head: 0, isCommitFailing: false },
): ReturnType<typeof mock.clock> {
  on('tool.list', () => ({ value: offered.map(name => ({ name })) }) as never)
  const files = new Map<string, string>()
  const key = (path: string) => path.replaceAll('\\', '/')
  const clock = mock.clock(on, { now: Date.UTC(2026, 10, 22, 9, 0, 0) })
  mock.env(on, { USERPROFILE: 'C:/Users/me' })
  on('fs.read', ($, e) => {
    const text = files.get(key(e.path))
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', ($, e) => {
    files.set(key(e.path), e.text)
    return { value: undefined }
  })
  on('fs.list', () => ({ value: [] }) as never)
  // The repo is the session's folder; git outside it finds none and exits 128, as `rev-parse --verify` does.
  on('process.run', ($, e) => {
    const { argv, init } = e as never as { argv: string[]; init?: { cwd?: string } }
    const isHeadRead = argv.includes('rev-parse')
    const exitCode = isHeadRead && init?.cwd !== 'C:/Repos/x' ? 128 : 0
    const stdout = isHeadRead && exitCode === 0 ? `${git.head}\n` : ''
    return { value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.cwd', () => ({ value: 'C:/Repos/x' }))
  on('session.id', () => ({ value: 'sess-a' }))
  on('session.root', () => ({ value: 'C:/Repos/x' }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', { tool: 'TaskCreate' }, () => ({ result: {} }) as never)
  on('tool.call', { tool: 'TaskUpdate' }, () => ({ result: {} }) as never)
  on('tool.call', { tool: 'TaskList' }, () => ({ result: { tasks: [] } }) as never)
  // A call that outruns its timeout goes on in the background, and its answer names the run.
  on('tool.call', { tool: ['Bash', 'PowerShell'] }, ($, e) => {
    if (!git.isCommitFailing) git.head += 1
    const isMoved = (e as { timeout?: number }).timeout === 1
    const record = isMoved ? { backgroundTaskId: 'b1' } : { stdout: 'ok', stderr: '', interrupted: false }
    return { result: record } as never
  })
  on('tool.call', { tool: ['Edit', 'Read'] }, () => ({ result: 'ok' }) as never)
  return clock
}

async function call($: Engine, input: Record<string, unknown>): Promise<Answer> {
  return (await $.tool.call(input as never)) as never as Answer
}

async function started($: Engine): Promise<void> {
  await $.turn.start({ turnId: 't' } as never)
  await call($, { tool: 'TaskCreate', subject: 'ship the fix', description: 'PR #12 is open' })
  await call($, { tool: 'TaskCreate', subject: 'rename', description: 'last step' })
  await call($, { tool: 'TaskUpdate', taskId: '2', metadata: { hold: 'the owner moves the folder' } })
}

test('a commit waits for a list change since the last commit, and shows each open task', async ($, on) => {
  world(on)
  await started($)
  expect((await call($, { tool: 'Bash', command: 'git commit -m "fix: a"' })).deny).toBe(undefined)
  const refused = (await call($, { tool: 'Bash', command: 'git add -u; git commit -m "fix: b"' })).deny ?? ''
  expect(refused).toContain('Update the task list before this commit')
  expect(refused).toContain('#1 "ship the fix" (pending). PR #12 is open')
  expect(refused).toContain('#2 "rename" (on hold, waits on: the owner moves the folder). last step')
  await call($, { tool: 'TaskList' })
  expect((await call($, { tool: 'Bash', command: 'git commit -m "fix: b"' })).deny).toContain('before this commit')
  await call($, { tool: 'TaskUpdate', taskId: '1', description: 'PR #12 open, fix b committed' })
  expect((await call($, { tool: 'PowerShell', command: 'git commit -m "fix: b"' })).deny).toBe(undefined)
})

test('a commit keeps the list change only when HEAD where it ran stayed put', async ($, on) => {
  // HEAD in the session's folder never moves, so each row's commit failed there or ran elsewhere.
  const git = { head: 0, isCommitFailing: true }
  world(on, ['TaskCreate', 'TaskUpdate', 'Bash', 'PowerShell'], git)
  await started($)
  // [shell call, whether the next commit still needs a list change]
  const rows: [Record<string, unknown>, boolean][] = [
    // With nothing staged the commit fails, but the call exits 0 since the log ran last.
    [{ tool: 'Bash', command: 'git commit -m "fix: a"; git log -1' }, false],
    [{ tool: 'Bash', command: 'git add -u && git commit -m "cd elsewhere" || git status' }, false],
    // Any other shape may commit in another repo or after the call returns: a clean exit counts.
    [{ tool: 'Bash', command: 'git -C ../other commit -m a' }, true],
    [{ tool: 'Bash', command: 'cd ../other && git commit -m a' }, true],
    [{ tool: 'Bash', command: 'env --chdir=../other git commit -m a' }, true],
    [{ tool: 'PowerShell', command: 'Set-Location ../other; git commit -m a' }, true],
    [{ tool: 'Bash', command: 'GIT_DIR=../other/.git git commit -m a' }, true],
    [{ tool: 'PowerShell', command: "$env:git_dir = '../other/.git'; git commit -m a" }, true],
    [{ tool: 'PowerShell', command: `git commit -m "$($env:GIT_DIR = '../other/.git')a"` }, true],
    [{ tool: 'Bash', command: 'git submodule foreach git commit -m a' }, true],
    // A step that moves HEAD itself hides whether the commit did.
    [{ tool: 'Bash', command: 'git commit -m a && git checkout main' }, true],
    [{ tool: 'Bash', command: 'git pull && git commit -m a' }, true],
    [{ tool: 'Bash', command: 'git commit -m a &' }, true],
    [{ tool: 'Bash', command: 'git commit -m a', run_in_background: true }, true],
    [{ tool: 'Bash', command: 'git commit -m a', timeout: 1 }, true],
  ]
  for (const [index, [input, isSpent]] of rows.entries()) {
    await call($, { tool: 'TaskUpdate', taskId: '1', description: `before row ${index}` })
    expect((await call($, input)).deny).toBe(undefined)
    const next = await call($, { tool: 'Bash', command: 'git commit -m next' })
    expect([input.command, next.deny !== undefined]).toEqual([input.command, isSpent])
  }
})

test('only a git commit waits', async ($, on) => {
  world(on)
  await started($)
  await call($, { tool: 'Bash', command: 'git commit -m first' })
  const rows: [string, boolean][] = [
    ['git -C P:/repo commit -m x', true],
    ['git -c user.name=x commit -m x', true],
    ['git log --grep commit', false],
    ['git push origin main', false],
    ['cd P:/repo; git add -u && git commit -m x', true],
    ['echo "git commit later"', false],
    ['git commit-graph write --reachable', false],
    ['gh pr comment 5 --body "tests pass; git commit is next"', false],
    ["cat > steps.md <<'EOF'\ngit commit -m x\nEOF", false],
    // Claude Code's own commit form, after a comment whose apostrophe opens no quote.
    ["# don't skip the hooks\ngit commit -m \"$(cat <<'EOF'\nfix: x\nEOF\n)\"", true],
    ["echo it\\'s; git commit -m 'x'", true],
    ["echo $'it\\'s'; git commit -m x", true],
    // A quote spanning lines, or a shift, opens no here-doc; a body's own quotes stay text.
    ['gh pr comment 5 --body "notes\nuse cat <<EOF here"\ngit commit -m x', true],
    ['echo $((1<<n))\ngit commit -m x', true],
    ["cat > notes.md <<\\EOF\nDon't merge yet\nEOF\ngit commit -m x", true],
    ['echo "$( (( n = a<<b )) )"\ngit commit -m x', true],
    // `((` that closes on `) …` with no second `)` is a subshell in a subshell, not arithmetic.
    ['((cd sub); git commit -m x)', true],
    ['echo "$((cd a); echo ")")"\ngit commit -m x', true],
    ['echo "$( ((echo "("); echo) )"\ngit commit -m x', true],
    // Real arithmetic stays arithmetic: read as a subshell, `<<b` would open a here-doc.
    ['(( n = a<<b ))\ngit commit -m x', true],
    ["git commit -F - <<'EOF'\nfix: the \"quoted\" word\nEOF\ngit log", true],
    ['cat <<EOF\nit\'s "half\nEOF\necho "git commit"', false],
    // A long run of options answers at once.
    [`git${' --x'.repeat(200)} log`, false],
  ]
  for (const [command, isRefused] of rows) {
    const answer = await call($, { tool: 'Bash', command })
    expect([command, answer.deny !== undefined]).toEqual([command, isRefused])
  }
  const powerShell: [string, boolean][] = [
    ["# don't skip the hooks\ngit commit -m x", true],
    ["@'\nsee <<EOF\n'@ | Out-File n.md\ngit commit -m x", true],
    ["@'\ngit commit -m x\n'@ | Out-File n.md", false],
    ['git log --grep "a `"commit`" word"', false],
  ]
  for (const [command, isRefused] of powerShell) {
    const answer = await call($, { tool: 'PowerShell', command })
    expect([command, answer.deny !== undefined]).toEqual([command, isRefused])
  }
})

test('a session with no task tool lets every commit through', async ($, on) => {
  world(on, ['Bash'])
  await $.turn.start({ turnId: 't' } as never)
  expect((await call($, { tool: 'Bash', command: 'git commit -m first' })).deny).toBe(undefined)
  expect((await call($, { tool: 'Bash', command: 'git commit -m second' })).deny).toBe(undefined)
})

test('the first edit after a list change names the task in progress, the next one says nothing', async ($, on) => {
  world(on)
  await started($)
  await call($, { tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  const first = await call($, { tool: 'Edit', file_path: 'a.ts', old_string: 'a', new_string: 'b' })
  expect((first.context ?? []).join(' ')).toContain('record it on #1 "ship the fix"')
  const second = await call($, { tool: 'Edit', file_path: 'a.ts', old_string: 'b', new_string: 'c' })
  expect((second.context ?? []).join(' ')).not.toContain('Code changed')
})

test('a /clear starts the next session with its first commit held, an amend too', async ($, on) => {
  world(on)
  await started($)
  expect((await call($, { tool: 'Bash', command: 'git commit -m "fix: a"' })).deny).toBe(undefined)
  // The earlier session leaves a list change and a commit behind; the /clear drops both.
  await call($, { tool: 'TaskUpdate', taskId: '1', description: 'fix a committed' })
  await $.session.end({ reason: 'clear', sessionId: 'sess-a' } as never)
  // The commit the amend would replace was made by the earlier session, under its own list.
  for (const command of ['git commit -m first', 'git commit --amend --no-edit']) {
    const deny = (await call($, { tool: 'Bash', command })).deny ?? ''
    expect([command, deny.includes('before this commit')]).toEqual([command, true])
  }
})

test("a subagent's commit is not held", async ($, on) => {
  world(on)
  await started($)
  await call($, { tool: 'Bash', command: 'git commit -m first' })
  const answer = await call($, { tool: 'Bash', command: 'git commit -m second', agentId: 'sub-1' })
  expect(answer.deny).toBe(undefined)
})

test('a commit waits while two tasks are in progress, and goes once one is set back', async ($, on) => {
  world(on)
  await started($)
  await call($, { tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  await call($, { tool: 'TaskCreate', subject: 'docs', description: 'the skill text' })
  await call($, { tool: 'TaskUpdate', taskId: '3', status: 'in_progress' })
  const refused = (await call($, { tool: 'Bash', command: 'git commit -m x' })).deny ?? ''
  expect(refused).toContain('2 tasks are in progress')
  expect(refused).toContain('#3 "docs" (in progress)')
  expect(refused).not.toContain('Update the task list before this commit')
  await call($, { tool: 'TaskUpdate', taskId: '3', status: 'pending' })
  expect((await call($, { tool: 'Bash', command: 'git commit -m x' })).deny).toBe(undefined)
})

test('a commit waits on a hold unchecked for over 6 hours, until it is set again', async ($, on) => {
  const clock = world(on)
  await started($)
  await clock.advance(6 * 60 * 60 * 1000)
  expect((await call($, { tool: 'Bash', command: 'git commit -m a' })).deny).toBe(undefined)
  await clock.advance(1)
  await call($, { tool: 'TaskUpdate', taskId: '1', description: 'PR #12 merged' })
  const refused = (await call($, { tool: 'Bash', command: 'git commit -m b' })).deny ?? ''
  expect(refused).toContain('last checked over 6 hours ago')
  expect(refused).toContain('#2 "rename" (on hold, waits on: the owner moves the folder)')
  await call($, { tool: 'TaskUpdate', taskId: '2', metadata: { hold: 'the owner moves the folder' } })
  expect((await call($, { tool: 'Bash', command: 'git commit -m b' })).deny).toBe(undefined)
})

test('only a commit that lands uses up the list change, and an amend of it needs none', async ($, on) => {
  on('tool.call', { tool: 'Bash' }, ($, e, next) => {
    const command = String((e as { command?: unknown }).command)
    if (command.includes('refused')) return { deny: 'a guard refused it' } as never
    if (command.includes('fails')) return { isError: true, result: 'Exit code 1', text: 'Exit code 1' } as never
    return next(e)
  })
  world(on)
  await started($)
  expect((await call($, { tool: 'Bash', command: 'git commit -m refused' })).deny).toBe('a guard refused it')
  expect((await call($, { tool: 'Bash', command: 'git commit -m fails' })).deny).toBe(undefined)
  expect((await call($, { tool: 'Bash', command: 'git commit -m "fix: a"' })).deny).toBe(undefined)
  expect((await call($, { tool: 'Bash', command: 'git commit -q --amend -m "fix: a."' })).deny).toBe(undefined)
  expect((await call($, { tool: 'PowerShell', command: 'git commit --amend --no-edit' })).deny).toBe(undefined)
  const quoted = await call($, { tool: 'Bash', command: 'git commit -m "fix: b --amend"' })
  expect(quoted.deny).toContain('before this commit')
  // A plain commit chained with an amend, either way round, still waits.
  for (const command of ['git commit -m b && git commit --amend', 'git commit --amend; git commit -m b']) {
    const deny = (await call($, { tool: 'Bash', command })).deny ?? ''
    expect([command, deny.includes('before this commit')]).toEqual([command, true])
  }
  // An amend made after the list changed leaves that change for the next commit.
  await call($, { tool: 'TaskUpdate', taskId: '1', description: 'fix b next' })
  expect((await call($, { tool: 'Bash', command: 'git commit --amend --no-edit' })).deny).toBe(undefined)
  expect((await call($, { tool: 'Bash', command: 'git commit -m "fix: b"' })).deny).toBe(undefined)
  expect((await call($, { tool: 'Bash', command: 'git commit -m "fix: b"' })).deny).toContain('before this commit')
})
