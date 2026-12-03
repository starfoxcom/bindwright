import { expect, test } from 'claude-code/testing'
import { world } from './world'

// The owner claim between loads of the mod in one session, on a build whose file writes take a version.

const POLL_MS = 30_000
const OWNER = 'C:/Users/me/.claude/mods-data/ci-watch/s1.owner'

test('a takeover from an older load that a newer load claims first retires this instance', async ($, on) => {
  const { seen, clock } = world(on)
  seen.versions = new Map()
  await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
  seen.isReadable = true
  await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
  // This instance reads an older load's name, and a newer load claims the session before it writes its own.
  seen.files.set(OWNER, '1-an-older-instance')
  seen.duringOwnerRead = () => {
    seen.duringOwnerRead = undefined
    seen.files.set(OWNER, 'a-newer-instance')
    seen.versions?.set(OWNER, (seen.versions.get(OWNER) ?? 1) + 1)
  }
  seen.bucket = 'fail'
  for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
  expect(seen.files.get(OWNER)).toBe('a-newer-instance')
  expect(seen.prompts).toEqual([])
})
