import { expect, test } from 'claude-code/testing'
import { world } from './world'

// The owner claim between loads of the mod in one session, on a build whose file writes take a version.

const POLL_MS = 30_000
const OWNER = 'C:/Users/me/.claude/mods-data/ci-watch/s1.owner'

// Whether a newer load claims the session after this instance read an older load's name and before it writes
// its own; what the owner file names after the polls, and whether this instance still wakes the session.
const isThisLoad = (owner: string | undefined) => /^\d+-/.test(owner ?? '') && owner !== '1-an-older-instance'
const TAKEOVERS: [string, boolean, (owner: string | undefined) => boolean, number][] = [
  ['a takeover from an older load lands and this instance owns the session', false, isThisLoad, 1],
  [
    'a takeover from an older load that a newer load claims first retires this instance',
    true,
    owner => owner === 'a-newer-instance',
    0,
  ],
]
for (const [label, isBeaten, owns, wakes] of TAKEOVERS) {
  test(label, async ($, on) => {
    const { seen, clock } = world(on)
    seen.versions = new Map()
    await $.session.start({ cwd: 'C:/repo', surface: 'terminal', isInteractive: true })
    seen.isReadable = true
    await $.tool.call({ tool: 'Bash', command: 'git push origin feature/x' } as never)
    seen.files.set(OWNER, '1-an-older-instance')
    if (isBeaten) {
      seen.duringOwnerRead = () => {
        seen.duringOwnerRead = undefined
        seen.files.set(OWNER, 'a-newer-instance')
        seen.versions?.set(OWNER, (seen.versions.get(OWNER) ?? 1) + 1)
      }
    }
    seen.bucket = 'fail'
    for (let poll = 0; poll < 4; poll++) await clock.advance(POLL_MS)
    expect([label, owns(seen.files.get(OWNER)), seen.prompts.length]).toEqual([label, true, wakes])
  })
}
