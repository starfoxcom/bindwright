import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import type { DiskRecord, DueReads, WeekFields } from '../hooks/disk'
import {
  COMPACT_GAP_BYTES,
  diskText,
  dueReads,
  GROWTH_FLAG_BYTES,
  isSparseFile,
  newerRecord,
  parseStat,
  parseUsedBytes,
  readRecord,
  rollWeek,
  shownGrowth,
  SIZE_READ_MS,
  TICK_SLACK_MS,
  USED_READ_MS,
  WEEK_MS,
} from '../hooks/disk'
import {
  knownSumOf, clockTime, gitHubAnswer, isListed, mergeReading, pgrepPattern, pressResult, reposOf, rowText,
  sumOf,
} from '../hooks/register'
import type { RunnerState, RunnerView } from '../types'

// The shipped rules.ts is empty, so the drawn row is tested through the machine's list file, which
// the tests fake.
const NOW = Date.UTC(2026, 9, 2, 17, 0, 0)
const GIB = 1024 ** 3
const MIB = 1024 ** 2
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16)
const ON: RunnerView = { label: 'runners', isOn: true, online: 4, busy: 1, queued: 2, nextRun: NOW + 3_600_000 }

test('the row names state, online and busy runners, queued runs and the scheduled time', () => {
  expect(rowText(ON, NOW, hhmm)).toBe('runners on · 4 online · 1 busy · 2 queued · next 18:00 (scheduled)')
  expect(rowText({ label: 'runners', isOn: false, online: 0 }, NOW, hhmm)).toBe('runners off · 0 online')
  expect(rowText({ label: 'local', isOn: true }, NOW, hhmm)).toBe('local on')
})

test('the row names the projects its runner set serves', () => {
  expect(rowText({ ...ON, projects: ['my-game'] }, NOW, hhmm)).toBe(
    'runners on (my-game) · 4 online · 1 busy · 2 queued · next 18:00 (scheduled)',
  )
  const several: RunnerView = { label: 'ci', isOn: false, projects: ['my-game', 'tools'] }
  expect(rowText(several, NOW, hhmm)).toBe('ci off (my-game, tools)')
  expect(rowText({ label: 'local', isOn: true, projects: [] }, NOW, hhmm)).toBe('local on')
})

test('an entry serves its one repo, every repo of its list, or none', () => {
  expect(reposOf({ repo: 'me/my-game' })).toEqual(['me/my-game'])
  expect(reposOf({ repo: ['me/my-game', 'me/tools'] })).toEqual(['me/my-game', 'me/tools'])
  expect(reposOf({})).toEqual([])
  expect(reposOf({ repo: ['me/a', 5, ''] as unknown as string[] })).toEqual(['me/a'])
  expect(reposOf({ repo: '' })).toEqual([])
  // A repo listed twice, in any letter case, is served once.
  expect(reposOf({ repo: ['me/X', 'me/tools', 'me/x'] })).toEqual(['me/X', 'me/tools'])
})

test('counts sum across repos, and are unknown when any repo failed to read', () => {
  expect(sumOf([2, 3])).toBe(5)
  expect(sumOf([0])).toBe(0)
  expect(sumOf([2, undefined])).toBeUndefined()
  expect(sumOf([undefined, undefined])).toBeUndefined()
})

test('busy runners across repos keep the known busy ones when a read failed, and are unknown only if none', () => {
  const cases: [name: string, busy: (number | undefined)[], shown: number | undefined][] = [
    ['every repo answered', [1, 2], 3],
    ['every repo answered idle', [0, 0], 0],
    ['one answered busy while another failed', [undefined, 2], 2],
    ['the rest answered idle and one failed', [undefined, 0], undefined],
    ['every read failed', [undefined, undefined], undefined],
  ]
  for (const [name, busy, shown] of cases) expect([name, knownSumOf(busy)]).toEqual([name, shown])
})

test('the row ends with the disk size and the data inside it, once both are read', () => {
  const withDisk: RunnerView = { ...ON, diskBytes: 23 * GIB, usedBytes: 12 * GIB }
  expect(rowText(withDisk, NOW, hhmm)).toBe(
    'runners on · 4 online · 1 busy · 2 queued · next 18:00 (scheduled) · disk 23.0 GB (12.0 used, compact)',
  )
})

test('a runner started under two minutes ago shows as starting, not offline', () => {
  const fresh: RunnerView = { label: 'runners', isOn: true, online: 0, startedAt: NOW - 119_999 }
  expect(rowText(fresh, NOW, hhmm)).toBe('runners on · starting')
  expect(rowText({ ...fresh, startedAt: NOW - 120_000 }, NOW, hhmm)).toBe('runners on · 0 online')
  expect(rowText({ ...fresh, online: 3 }, NOW, hhmm)).toBe('runners on · 3 online')
})

const NAMED: RunnerView = {
  label: 'my-game',
  isOn: true,
  projects: ['my-game'],
  online: 2,
  busy: 1,
  queued: 2,
  nextRun: NOW + 3_600_000,
  runners: [
    { name: 'linux-1', state: 'busy' },
    { name: 'linux-2', state: 'idle' },
    { name: 'win', state: 'offline' },
  ],
}
const ROW_CASES: [name: string, row: RunnerView, text: string][] = [
  [
    'named runners replace the counts, in order',
    NAMED,
    'my-game on · linux-1 busy · linux-2 idle · win offline · 2 queued · next 18:00 (scheduled)',
  ],
  [
    'a set starting with none online says starting, not its offline runners',
    { label: 'runners', isOn: true, online: 0, startedAt: NOW - 1_000, runners: [{ name: 'win', state: 'offline' }] },
    'runners on · starting',
  ],
  [
    'an off set names its offline runners',
    {
      label: 'runners',
      isOn: false,
      online: 0,
      busy: 0,
      runners: [
        { name: 'win', state: 'offline' },
        { name: 'mac', state: 'offline' },
      ],
    },
    'runners off · win offline · mac offline',
  ],
  [
    'an empty runner list keeps the counts',
    { label: 'runners', isOn: true, online: 0, busy: 0, runners: [] },
    'runners on · 0 online',
  ],
  ['a failed read shows neither runners nor counts', { label: 'runners', isOn: true }, 'runners on'],
  [
    'a project named as the label is left out, in any case',
    { label: 'my-game', isOn: true, projects: ['My-Game'] },
    'my-game on',
  ],
  [
    'a project that differs from the label stays',
    { label: 'my-game', isOn: true, projects: ['tools'] },
    'my-game on (tools)',
  ],
  [
    'a shared disk says so',
    { label: 'local', isOn: true, diskBytes: 23 * GIB, usedBytes: 12 * GIB, isDiskShared: true },
    'local on · shared disk 23.0 GB (12.0 used, compact)',
  ],
]
test('a row names each runner with its state, and the project named as the label is left out', () => {
  for (const [name, row, text] of ROW_CASES) expect([name, rowText(row, NOW, hhmm)]).toEqual([name, text])
})

test('the scheduled time shows in the local zone, or says UTC when the zone is unknown', () => {
  const nightly = Date.UTC(2026, 9, 3, 2, 30)
  // getTimezoneOffset is minutes behind UTC: 360 is UTC-6.
  expect(clockTime(nightly, 360)).toBe('20:30')
  expect(clockTime(nightly, -330)).toBe('08:00')
  expect(clockTime(nightly, 0)).toBe('02:30')
  expect(clockTime(nightly, null)).toBe('02:30 UTC')
})

test('parseUsedBytes reads the number under the df header, and null for anything else', () => {
  const cases: [name: string, text: string, bytes: number | null][] = [
    ['normal output', 'Used\n12345678', 12345678],
    ['trailing newline', 'Used\n12345678\n', 12345678],
    ['garbage', 'Used\nnot a number\n', null],
    ['header only', 'Used\n', null],
    ['empty', '', null],
  ]
  for (const [name, text, bytes] of cases) expect([name, parseUsedBytes(text)]).toEqual([name, bytes])
})

test('diskText flags compacting or trimming from exactly 10 GB of gap, and waits until both fields are read', () => {
  const diskRow = (diskBytes: number, usedBytes: number, isSparse?: boolean): RunnerView => ({
    ...ON,
    diskBytes,
    usedBytes,
    isSparse,
  })
  const gap = 12 * GIB + COMPACT_GAP_BYTES
  const cases: [name: string, row: RunnerView, text: string | undefined][] = [
    ['the gap under 10 GB', diskRow(20 * GIB, 12 * GIB), 'disk 20.0 GB (12.0 used)'],
    ['the gap exactly 10 GB', diskRow(gap, 12 * GIB), 'disk 22.0 GB (12.0 used, compact)'],
    ['the gap one byte under 10 GB', diskRow(gap - 1, 12 * GIB), 'disk 22.0 GB (12.0 used)'],
    ['the gap exactly 10 GB, not sparse', diskRow(gap, 12 * GIB, false), 'disk 22.0 GB (12.0 used, compact)'],
    ['the gap exactly 10 GB, sparse', diskRow(gap, 12 * GIB, true), 'disk 22.0 GB (12.0 used, trim)'],
    ['the gap one byte under 10 GB, sparse', diskRow(gap - 1, 12 * GIB, true), 'disk 22.0 GB (12.0 used)'],
    ['no data reading', { ...ON, diskBytes: 20 * GIB }, undefined],
    ['no disk reading', { ...ON, usedBytes: 12 * GIB }, undefined],
  ]
  for (const [name, row, text] of cases) expect([name, diskText(row)]).toEqual([name, text])
})

test('diskText names the data growth over a week from 5 GB up, and says nothing below it', () => {
  // The disk sits 1 GB above the data, so the gap alone never flags a compact.
  const grown = (grewBytes: number, diskBytes = 13 * GIB): RunnerView => ({
    ...ON,
    diskBytes,
    usedBytes: 12 * GIB,
    grewBytes,
  })
  const cases: [name: string, row: RunnerView, text: string][] = [
    ['growth exactly 5 GB', grown(GROWTH_FLAG_BYTES), 'disk 13.0 GB (12.0 used, +5.0 GB in a week)'],
    ['growth one byte under 5 GB', grown(GROWTH_FLAG_BYTES - 1), 'disk 13.0 GB (12.0 used)'],
    ['growth over 5 GB', grown(6 * GIB), 'disk 13.0 GB (12.0 used, +6.0 GB in a week)'],
    [
      'growth with the gap to compact',
      grown(6 * GIB, 30 * GIB),
      'disk 30.0 GB (12.0 used, +6.0 GB in a week, compact)',
    ],
    ['shrinking data', grown(-6 * GIB), 'disk 13.0 GB (12.0 used)'],
  ]
  for (const [name, row, text] of cases) expect([name, diskText(row)]).toEqual([name, text])
})

test('parseStat reads the length and the allocated bytes, and null for anything else', () => {
  const cases: [name: string, text: string, stat: { size: number; allocated: number } | null][] = [
    ['normal output', '1073741824 69632', { size: 1073741824, allocated: 69632 }],
    ['trailing newline', '1073741824 69632\n', { size: 1073741824, allocated: 69632 }],
    ['garbage', 'big small\n', null],
    ['one number only', '69632\n', null],
    ['three numbers', '1 2 3\n', null],
    ['empty', '', null],
  ]
  for (const [name, text, stat] of cases) expect([name, parseStat(text)]).toEqual([name, stat])
})

test('a file is sparse only when its allocated bytes fall more than 1 MiB short of its length', () => {
  const cases: [name: string, stat: { size: number; allocated: number }, isSparse: boolean][] = [
    ['fully allocated', { size: GIB, allocated: GIB }, false],
    ['short by exactly 1 MiB', { size: GIB, allocated: GIB - MIB }, false],
    ['short by one byte over 1 MiB', { size: GIB, allocated: GIB - MIB - 1 }, true],
    ['64 KiB written into 1 GiB', { size: GIB, allocated: 69632 }, true],
  ]
  for (const [name, stat, isSparse] of cases) expect([name, isSparseFile(stat)]).toEqual([name, isSparse])
})

test('dueReads: the size every 15 min and the data every 60 s while on, the size on a stop, else nothing', () => {
  const fresh: DiskRecord = { isOn: true, sizeAt: NOW, usedAt: NOW }
  const usedDue = NOW - USED_READ_MS + TICK_SLACK_MS
  const sizeDue = NOW - SIZE_READ_MS + TICK_SLACK_MS
  const NONE: DueReads = { size: false, used: false }
  const cases: [name: string, last: DiskRecord | undefined, isOn: boolean, due: DueReads][] = [
    ['no last reading, on', undefined, true, { size: true, used: true }],
    ['no last reading, off', undefined, false, NONE],
    ['stopped since the last reading', fresh, false, { size: true, used: false }],
    ['still off, though both are due', { isOn: false, sizeAt: sizeDue, usedAt: usedDue }, false, NONE],
    ['switched on since the last reading', { ...fresh, isOn: false }, true, { size: true, used: true }],
    ['data read one early tick under 60 s ago', { ...fresh, usedAt: usedDue }, true, { size: false, used: true }],
    ['data read 1 ms more recently than that', { ...fresh, usedAt: usedDue + 1 }, true, { size: false, used: false }],
    ['size read one early tick under 15 min ago', { ...fresh, sizeAt: sizeDue }, true, { size: true, used: false }],
    ['size read 1 ms more recently than that', { ...fresh, sizeAt: sizeDue + 1 }, true, { size: false, used: false }],
    ['data never read, size fresh', { isOn: true, sizeAt: NOW }, true, { size: false, used: true }],
    ['a reading stamped after now', { ...fresh, sizeAt: NOW + 1 }, true, { size: true, used: false }],
  ]
  for (const [name, last, isOn, due] of cases) expect([name, dueReads(last, isOn, NOW)]).toEqual([name, due])
})

test('readRecord keeps the stored fields of the right type, and reads anything else as unset', () => {
  const stored: DiskRecord = {
    sizeAt: 1,
    usedAt: 2,
    isOn: true,
    diskBytes: 3,
    usedBytes: 4,
    isSparse: true,
    weekUsedBytes: 5,
    weekAt: 6,
    grewBytes: -7,
  }
  const cases: [name: string, value: unknown, record: DiskRecord][] = [
    ['a stored record', stored, stored],
    ['fields of the wrong type', { sizeAt: '1', isOn: 1, diskBytes: 'big', isSparse: 'yes' }, {}],
    ['negative and fractional numbers', { sizeAt: -1, usedAt: 1.5, diskBytes: -5, usedBytes: 2.5 }, {}],
    ['negative growth beside bad week fields', { grewBytes: -7, weekUsedBytes: 2.5, weekAt: -6 }, { grewBytes: -7 }],
    ['growth that is not a whole number', { grewBytes: 1.5 }, {}],
    ['a text value', 'text', {}],
    ['no record', undefined, {}],
  ]
  for (const [name, value, record] of cases) expect([name, readRecord(value)]).toEqual([name, record])
})

test('rollWeek starts a week, keeps it for 7 days, and closes it into the growth at 7 days', () => {
  const used = 12 * GIB
  const cases: [name: string, record: DiskRecord, week: WeekFields][] = [
    [
      'no week yet',
      { grewBytes: 1 },
      { weekUsedBytes: used, weekAt: NOW, grewBytes: 1 },
    ],
    [
      'a week that starts after now (the clock was set back)',
      { weekUsedBytes: 10 * GIB, weekAt: NOW + 1, grewBytes: 1 },
      { weekUsedBytes: used, weekAt: NOW, grewBytes: 1 },
    ],
    [
      'a week with no start reading to measure from',
      { weekAt: NOW - WEEK_MS, grewBytes: 1 },
      { weekUsedBytes: used, weekAt: NOW, grewBytes: 1 },
    ],
    [
      'a week one millisecond short of 7 days',
      { weekUsedBytes: 10 * GIB, weekAt: NOW - WEEK_MS + 1, grewBytes: 1 },
      { weekUsedBytes: 10 * GIB, weekAt: NOW - WEEK_MS + 1, grewBytes: 1 },
    ],
    [
      'a week of exactly 7 days',
      { weekUsedBytes: 10 * GIB, weekAt: NOW - WEEK_MS, grewBytes: 1 },
      { weekUsedBytes: used, weekAt: NOW, grewBytes: 2 * GIB },
    ],
    [
      'a span just under two weeks still closes into the growth',
      { weekUsedBytes: 10 * GIB, weekAt: NOW - 2 * WEEK_MS + 1, grewBytes: 1 },
      { weekUsedBytes: used, weekAt: NOW, grewBytes: 2 * GIB },
    ],
    [
      'a span of two weeks or more, the runners off between, shows no growth',
      { weekUsedBytes: 10 * GIB, weekAt: NOW - 2 * WEEK_MS, grewBytes: 1 },
      { weekUsedBytes: used, weekAt: NOW, grewBytes: undefined },
    ],
  ]
  for (const [name, record, week] of cases) expect([name, rollWeek(record, used, NOW)]).toEqual([name, week])
})

test('shownGrowth keeps a closed week growth for under two weeks after its close, and hides it after', () => {
  const growth = 6 * GIB
  const cases: [name: string, record: DiskRecord, shown: number | undefined][] = [
    ['no week yet', { grewBytes: growth }, undefined],
    ['a week closed just now', { weekAt: NOW, grewBytes: growth }, growth],
    ['one millisecond short of two weeks', { weekAt: NOW - 2 * WEEK_MS + 1, grewBytes: growth }, growth],
    ['two weeks after its close, the runners off', { weekAt: NOW - 2 * WEEK_MS, grewBytes: growth }, undefined],
    ['a close that lies ahead of now', { weekAt: NOW + 1, grewBytes: growth }, undefined],
  ]
  for (const [name, record, shown] of cases) expect([name, shownGrowth(record, NOW)]).toEqual([name, shown])
})

test("the newer of the stored record and the session's own is used, the own one on a tie", () => {
  const stored: DiskRecord = { isOn: true, sizeAt: NOW, usedAt: NOW }
  const cases: [name: string, own: DiskRecord | undefined, picked: 'stored' | 'own'][] = [
    ['no record of its own', undefined, 'stored'],
    ['its own is older', { isOn: false, sizeAt: NOW - 1, usedAt: NOW - 1 }, 'stored'],
    ['the same reading time', { isOn: false, sizeAt: NOW, usedAt: NOW }, 'own'],
    ['its own is newer', { isOn: true, sizeAt: NOW, usedAt: NOW + 1 }, 'own'],
  ]
  for (const [name, own, picked] of cases) {
    expect([name, newerRecord(stored, own)]).toEqual([name, picked === 'stored' ? stored : own])
  }
  expect(newerRecord({}, stored)).toBe(stored)
})

test('a reading keeps a Start or Stop pressed while it was being taken', () => {
  const reading: RunnerView[] = [{ label: 'runners', isOn: true, online: 0, gitHub: 'offline' }]
  const pressed: RunnerView[] = [{ label: 'runners', isOn: true, startedAt: NOW, isConfirming: true }]
  expect(mergeReading(reading, pressed, NOW)).toEqual([{ ...reading[0], startedAt: NOW, isConfirming: true }])
  // The confirm question ends once the runner is off; nothing pressed keeps nothing.
  const off: RunnerView[] = [{ label: 'runners', isOn: false }]
  expect(mergeReading(off, pressed, NOW)).toEqual([{ ...off[0], startedAt: NOW, isConfirming: false }])
  const online: RunnerView[] = [{ label: 'runners', isOn: true, online: 1, gitHub: 'online' }]
  const untouched = { ...online[0], startedAt: undefined, isConfirming: false }
  expect(mergeReading(online, undefined, NOW)).toEqual([untouched])
  // The job it asked about has ended: the next Stop asks again if a new one starts.
  const idle: RunnerView[] = [{ label: 'runners', isOn: true, online: 1, busy: 0 }]
  expect(mergeReading(idle, pressed, NOW)).toEqual([{ ...idle[0], startedAt: NOW, isConfirming: false }])
  // A failed Start stands until one of the runners is online: a running process can be another project's.
  const failed: RunnerView[] = [{ label: 'runners', isOn: false, isStartFailed: true }]
  expect(mergeReading(off, failed, NOW)[0]?.isStartFailed).toBe(true)
  const pressedFailed = [{ ...failed[0]!, ...pressResult(true, NOW) }]
  expect(mergeReading(reading, pressedFailed, NOW)[0]).toMatchObject({ isOn: false, isStartFailed: true })
  expect(mergeReading(online, pressedFailed, NOW)[0]?.isStartFailed).toBeUndefined()
  // Without an answer from GitHub nothing shows that its own runners came up.
  const unread: RunnerView[] = [{ label: 'runners', isOn: true, projects: ['my-game'], gitHub: 'unsure' }]
  expect(mergeReading(unread, pressedFailed, NOW)[0]).toMatchObject({ isOn: false, isStartFailed: true })
  // After a reload reorders the list, another runner at that index inherits nothing of it.
  const other: RunnerView[] = [{ label: 'other', isOn: true, online: 0, gitHub: 'offline' }]
  const pressedAll = [{ ...pressed[0]!, isStartFailed: true }]
  const clean = { ...other[0], isOn: false, startedAt: undefined, isStartFailed: undefined, isConfirming: false }
  expect(mergeReading(other, pressedAll, NOW)).toEqual([clean])
  expect(mergeReading(other, pressed, NOW)).toEqual([clean])
  const failedRow = mergeReading(reading, pressedFailed, NOW)[0]!
  expect(rowText(failedRow, NOW, hhmm)).toBe('runners off · 0 online · start failed')
  // A runner online for one check ends the failure, and the next check gets no grace from that Start.
  const recovered = mergeReading(online, pressedFailed, NOW)
  expect(mergeReading(reading, recovered, NOW + 60_000)[0]).toMatchObject({ isOn: false, startedAt: undefined })
})

test("a set's state for each mix of its repos' runner lists, plain and after a failed Start", () => {
  const up: RunnerState[] = [{ name: 'a-1', state: 'busy' }]
  const down: RunnerState[] = [{ name: 'b-1', state: 'offline' }]
  const cases: [name: string, lists: (RunnerState[] | null)[], isOn: boolean, isOnAfterFailure: boolean][] = [
    ['no repo', [], true, true],
    ['lists none', [[]], true, true],
    ['one online', [up], true, true],
    ['one online, one unread', [up, null], true, true],
    ['one online, one offline', [up, down], true, true],
    ['all offline', [down, down], false, false],
    ['one offline, one unread', [down, null], true, false],
    ['one offline, one lists none', [down, []], true, false],
    ['one unread, one lists none', [null, []], true, false],
    ['unread', [null], true, false],
  ]
  const failed: RunnerView[] = [{ label: 'runners', isOn: false, isStartFailed: true }]
  for (const [name, lists, isOn, isOnAfterFailure] of cases) {
    const reading: RunnerView[] = [{ label: 'runners', isOn: true, gitHub: gitHubAnswer(lists) }]
    const after = mergeReading(reading, failed, NOW)[0]
    expect([name, mergeReading(reading, undefined, NOW)[0]?.isOn, after?.isOn, after?.isStartFailed])
      .toEqual([name, isOn, isOnAfterFailure, isOnAfterFailure ? undefined : true])
  }
})

test('a set is on for two minutes after Start while GitHub still reports its runners offline', () => {
  const reading: RunnerView[] = [{ label: 'runners', isOn: true, online: 0, gitHub: 'offline' }]
  const started: RunnerView[] = [{ label: 'runners', isOn: false, startedAt: NOW }]
  expect(mergeReading(reading, started, NOW + 119_999)[0]?.isOn).toBe(true)
  expect(mergeReading(reading, started, NOW + 120_000)[0]?.isOn).toBe(false)
})

test('a process counts as running only under its own full name', () => {
  const tasklist = [
    '"vmmemWSL","4120","Services","0","1,024 K"',
    '"Runner.Listener.exe","8812","Console","1","90 K"',
  ].join('\r\n')
  expect(isListed(tasklist, 'vmmemWSL')).toBe(true)
  expect(isListed(tasklist, 'VMMEMWSL')).toBe(true)
  expect(isListed(tasklist, 'Runner.Listener')).toBe(true)
  expect(isListed(tasklist, 'Runner.Listener.exe')).toBe(true)
  expect(isListed(tasklist, 'vmmem')).toBe(false)
  expect(isListed(tasklist, 'Runner')).toBe(false)
  expect(isListed('', 'vmmemWSL')).toBe(false)
})

test('the pgrep pattern cannot match another pgrep looking for the same runner', () => {
  // The bracketed first letter still matches the runner, but not the pattern's own text.
  expect(pgrepPattern('Runner.Listener')).toBe('[R]unner.Listener')
  expect(new RegExp(pgrepPattern('Runner.Listener')).test('./bin/Runner.Listener run')).toBe(true)
  expect(new RegExp(pgrepPattern('Runner.Listener')).test('pgrep -f [R]unner.Listener')).toBe(false)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`with no runners listed the band draws nothing of its own on ${surface}`, async ($, on) => {
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('command.register', ($, e) => ({ value: { command: e.name } as never }))
    on('ui.render', () => ({ type: 'Box', props: { key: 'beneath' }, children: [] }) as never)
    await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
    const props = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
    const ui = await $.ui.mount({ plugin: 'runners', surface, component: 'AbovePrompt', props })
    expect(await ui.find({ key: 'beneath' })).toBeDefined()
    expect(await ui.find({ key: 'runner-0' })).toBeUndefined()
  })
}

// A runner from the machine's own list file draws its row and buttons on both surfaces.
const LISTED = [{ label: 'local', processes: ['Runner.Listener'], start: ['start-runners'], stop: [['stop-runners']] }]
const LIST_FILE = 'C:/Users/me/.claude/mods-data/runners/runners.json'
const registered: { name: string; description?: string; argumentHint?: string }[] = []

// `files`: more readable files, by full path or, for the manifest, `plugin.json`. `gh`: a `gh` call's
// output, or null for a call that fails.
type Gh = (argv: string[]) => string | null
function machine(
  on: On,
  isUp: () => boolean,
  files: Record<string, string> = {},
  startExit = () => 0,
  gh: Gh = () => null,
) {
  const runs: string[][] = []
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/Users/me', OS: 'Windows_NT' })
  on('fs.read', ($, e) => {
    const path = e.path.replaceAll('\\', '/')
    const extra = files[path] ?? (path.endsWith('/plugin.json') ? files['plugin.json'] : undefined)
    if (extra !== undefined) return { value: extra }
    if (path !== LIST_FILE) throw new Error('ENOENT')
    return { value: JSON.stringify(LISTED) }
  })
  on('fs.write', ($, e) => {
    files[e.path.replaceAll('\\', '/')] = e.text
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    if (e.argv[0] === 'gh') {
      const answer = gh([...e.argv])
      return { value: { exitCode: answer === null ? 1 : 0, stdout: answer ?? '', stderr: '' } } as never
    }
    const listed = '"Explorer.exe","3"\r\n"vmmemWSL.exe","2"\r\n' + (isUp() ? '"Runner.Listener.exe","1"\r\n' : '')
    const out = e.argv[0] === 'node' ? '360\n' : e.argv[0] === 'tasklist' ? listed : ''
    const exitCode = e.argv[0] === 'start-runners' ? startExit() : 0
    return { value: { exitCode, stdout: out, stderr: '' } } as never
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => {
    registered.push(e)
    return { value: { command: e.name } as never }
  })
  on('ui.render', () => ({ type: 'Box', props: { key: 'beneath' }, children: [] }) as never)
  return { runs, clock }
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a listed runner draws its row and Start, then Stop once up, on ${surface}`, async ($, on) => {
    let isRunning = false
    const { runs, clock } = machine(on, () => isRunning)
    await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
    // Session start does not wait for the first reading; it lands moments later.
    await clock.advance(1_000)
    const props = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
    const ui = await $.ui.mount({ plugin: 'runners', surface, component: 'AbovePrompt', props })
    expect(await ui.find({ key: 'runner-0' })).toBeDefined()
    expect(await ui.find({ key: 'runner-stop-0' })).toBeUndefined()

    isRunning = true
    await ui.press({ key: 'runner-start-0' })
    expect(runs).toContainEqual(['start-runners'])
    await clock.advance(1_000)
    await ui.redraw()
    expect(await ui.find({ key: 'runner-start-0' })).toBeUndefined()
    expect(await ui.find({ key: 'runner-stop-0' })).toBeDefined()
  })
}

test('a Start whose command fails says so on the row until the runners come up', async ($, on) => {
  let isRunning = false
  let exit = 1
  const { clock } = machine(on, () => isRunning, {}, () => exit)
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  await clock.advance(1_000)
  const props = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
  const ui = await $.ui.mount({ plugin: 'runners', surface: 'terminal', component: 'AbovePrompt', props })
  await ui.press({ key: 'runner-start-0' })
  await clock.advance(60_000)
  expect(await rowNow($)).toContain('start failed')
  exit = 0
  isRunning = true
  await ui.press({ key: 'runner-start-0' })
  await clock.advance(60_000)
  expect(await rowNow($)).not.toContain('start failed')
})

// The runner lists each repo's read gives, before and from the Stop press on; null: the read fails.
const ONE_BUSY = 'job\tonline\ttrue\n'
const ONE_IDLE = 'spare\tonline\tfalse\n'
type Reads = [a: string | null, b: string | null]
const PARTIAL_READS: [name: string, before: Reads, after: Reads][] = [
  ['the repo that cannot be read was the busy one', [ONE_BUSY, ONE_IDLE], [null, ONE_IDLE]],
  ['a repo that answers at the press reports a job started since', [ONE_IDLE, ONE_IDLE], [null, ONE_BUSY]],
  ['the busy repo fails at the press after a reading another repo failed', [null, ONE_BUSY], [null, null]],
]

for (const [name, before, after] of PARTIAL_READS) {
  test(`Stop asks about a busy runner while one repo of its set cannot be read: ${name}`, async ($, on) => {
    const twoRepos = [{ ...LISTED[0], repo: ['me/a', 'me/b'] }]
    let busy: Reads = before
    const gh: Gh = argv => {
      if (argv[3] === 'repos/me/a/actions/runners?per_page=100') return busy[0]
      if (argv[3] === 'repos/me/b/actions/runners?per_page=100') return busy[1]
      return argv[2]?.includes('status=queued') ? '' : null
    }
    const { runs, clock } = machine(on, () => true, { [LIST_FILE]: JSON.stringify(twoRepos) }, () => 0, gh)
    await startSession($)
    await clock.advance(1_000)
    const props = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
    const ui = await $.ui.mount({ plugin: 'runners', surface: 'terminal', component: 'AbovePrompt', props })
    const stopLabel = async () => (await ui.find({ key: 'runner-stop-0' }))?.props.label
    const stops = () => runs.filter(argv => argv[0] === 'stop-runners').length

    busy = after
    await ui.press({ key: 'runner-stop-0' })
    await ui.redraw()
    expect(stops()).toBe(0)
    expect(await stopLabel()).toBe('Stop anyway (a job is running)')
    // A check that still cannot read every repo keeps the question standing.
    await clock.advance(60_000)
    await ui.redraw()
    expect(await stopLabel()).toBe('Stop anyway (a job is running)')
    await ui.press({ key: 'runner-stop-0' })
    expect(stops()).toBe(1)
  })
}

// The processes of a set can run for another project, and its runners can be online on another computer.
const OFFLINE_LINE = 'spare\toffline\tfalse\n'
const ON_CASES: [name: string, processes: string[], reply: string | null, isOn: boolean][] = [
  ['its runners are offline, while its processes run', ['Explorer', 'vmmemWSL'], OFFLINE_LINE, false],
  ['one of its runners is online', ['vmmemWSL.exe'], ONE_IDLE, true],
  ['its runners cannot be read, so the processes decide', ['vmmemWSL'], null, true],
  ["its repo lists no runners, as with an organization's, so the processes decide", ['vmmemWSL'], '', true],
  ['one of its runners is online, but a process does not run here', ['Runner.Listener', 'vmmemWSL'], ONE_IDLE, false],
]
for (const [name, processes, reply, isOn] of ON_CASES) {
  test(`a set's state, when ${name}`, async ($, on) => {
    const set = [{ label: 'vm', processes, repo: 'me/my-game' }]
    const gh: Gh = argv =>
      argv[3] === 'repos/me/my-game/actions/runners?per_page=100'
        ? reply
        : argv[2]?.includes('status=queued') ? '' : null
    const { clock } = machine(on, () => false, { [LIST_FILE]: JSON.stringify(set) }, () => 0, gh)
    await startSession($)
    await clock.advance(1_000)
    expect(await rowNow($)).toContain(`vm ${isOn ? 'on' : 'off'}`)
  })
}

// A WSL runner whose disk figures go through the mod store, faked as working, failing every call, or
// readable but refusing every write. `seed` is a record already in the store.
const WSL = { distro: 'Ubuntu', disk: 'C:/wsl/ext4.vhdx' }
const DISK_KEY = 'disk:c:/wsl/ext4.vhdx'
const WSL_LISTED = [{ label: 'local', processes: ['Runner.Listener'], wsl: WSL }]
type StoreMode = 'working' | 'failing' | 'read-only'
// stopsAtGitHub: WSL is shut down while a check waits on `gh`. boots: how often df ran with WSL down.
type Host = { isUp: boolean; isStatFailing: boolean; stopsAtGitHub: boolean; boots: number }
// The disk's stat call: node with the file as its one argument.
const isStatRun = (argv: readonly string[]): boolean => argv[0] === 'node' && argv.length === 4
function wslMachine(on: On, mode: StoreMode, seed?: DiskRecord, listed: unknown[] = WSL_LISTED) {
  const runs: string[][] = []
  const store = new Map<string, unknown>(seed ? [[DISK_KEY, seed]] : [])
  const host: Host = { isUp: true, isStatFailing: false, stopsAtGitHub: false, boots: 0 }
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/Users/me', OS: 'Windows_NT' })
  on('fs.read', ($, e) => {
    if (e.path.replaceAll('\\', '/') !== LIST_FILE) throw new Error('ENOENT')
    return { value: JSON.stringify(listed) }
  })
  on('store.get', ($, e) => {
    if (mode === 'failing') throw new Error('store unreadable')
    return { value: store.get(e.key) }
  })
  on('store.set', ($, e) => {
    if (mode !== 'working') throw new Error('store unwritable')
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    const isStat = isStatRun(e.argv)
    if (e.argv[0] === 'gh' && host.stopsAtGitHub) host.isUp = false
    if (e.argv[0] === 'wsl.exe' && !host.isUp) host.boots += 1
    if (isStat && host.isStatFailing) return { value: { exitCode: 1, stdout: '', stderr: 'EBUSY' } } as never
    const stdout =
      e.argv[0] === 'tasklist'
        ? host.isUp ? '"Runner.Listener.exe","1"\r\n' : ''
        : e.argv[0] === 'wsl.exe'
          ? `Used\n${12 * GIB}\n`
          : isStat
            ? `${40 * GIB} ${30 * GIB}\n`
            : '360\n'
    return { value: { exitCode: 0, stdout, stderr: '' } } as never
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  const dfRuns = () => runs.filter(argv => argv[0] === 'wsl.exe').length
  const statRuns = () => runs.filter(isStatRun).length
  return { store, host, clock, counts: () => [dfRuns(), statRuns()] }
}

const startSession = ($: Engine) => $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
const rowNow = async ($: Engine) => {
  const answer = await $.command.run({ command: 'runners', args: '' } as never)
  return (answer as never as { text: string }).text
}
// A record another session wrote 20 minutes ago, so both figures are due.
const OLD_AT = NOW - 20 * 60_000
const OLD: DiskRecord = { isOn: true, sizeAt: OLD_AT, usedAt: OLD_AT, diskBytes: GIB, usedBytes: GIB }

const STORE_CASES: [mode: StoreMode, seed: DiskRecord | undefined][] = [
  ['working', undefined],
  ['failing', undefined],
  ['read-only', OLD],
]
for (const [mode, seed] of STORE_CASES) {
  test(`with a ${mode} store, the next check reads df again but not the file`, async ($, on) => {
    const { store, clock, counts } = wslMachine(on, mode, seed)
    await startSession($)
    await clock.advance(1_000)
    expect(counts()).toEqual([1, 1])
    if (mode === 'working') {
      const saved = { diskBytes: 30 * GIB, usedBytes: 12 * GIB, isSparse: true }
      expect(store.get(DISK_KEY)).toEqual(expect.objectContaining(saved))
    }
    // One full check period later: df is due again, the file size only after 15 min.
    await clock.advance(60_000)
    expect(counts()).toEqual([2, 1])
    expect(await rowNow($)).toContain('disk 30.0 GB (12.0 used, trim)')
  })
}

test('a fresh reading another session stored is shown without reading anything', async ($, on) => {
  const fresh: DiskRecord = { isOn: true, sizeAt: NOW, usedAt: NOW, diskBytes: 25 * GIB, usedBytes: 5 * GIB }
  const { clock, counts } = wslMachine(on, 'working', fresh)
  await startSession($)
  await clock.advance(1_000)
  expect(counts()).toEqual([0, 0])
  expect(await rowNow($)).toContain('disk 25.0 GB (5.0 used, compact)')
})

test('a stop reads the file size, retries it after a failure, and never runs df while off', async ($, on) => {
  const { host, clock, counts } = wslMachine(on, 'working')
  await startSession($)
  await clock.advance(1_000)
  host.isUp = false
  host.isStatFailing = true
  await clock.advance(60_000)
  expect(counts()).toEqual([1, 2])
  host.isStatFailing = false
  await clock.advance(60_000)
  expect(counts()).toEqual([1, 3])
  await clock.advance(60_000)
  expect(counts()).toEqual([1, 3])
})

test('a check never boots WSL again when it is shut down during the calls to GitHub', async ($, on) => {
  const listed = ['a', 'b'].map(name => ({ ...WSL_LISTED[0], label: name, repo: `me/${name}` }))
  const { host, clock, counts } = wslMachine(on, 'working', undefined, listed)
  host.stopsAtGitHub = true
  await startSession($)
  await clock.advance(1_000)
  expect([counts(), host.boots]).toEqual([[1, 1], 0])
})

test('/runners shows its arguments in the menu, lists them on help and names each runner', async ($, on) => {
  const { clock } = machine(on, () => true)
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  const command = registered.find(c => c.name === 'runners')
  expect(command?.argumentHint).toBe('[help | add | settings | set | phone]')
  // The menu's description names every verb the hint does.
  for (const verb of ['add', 'settings', 'set', 'phone', 'help']) expect(command?.description).toContain(verb)
  const help = (await $.command.run({ command: 'runners', args: 'help' } as never)) as { text: string }
  for (const line of help.text.split('\n').slice(1)) expect(line).toMatch(/^ {2}\/runners( \w+)? +\S/)
  // An unknown word gets the same list.
  expect(await $.command.run({ command: 'runners', args: 'bogus' } as never)).toEqual(help)
  await clock.advance(1_000)
  expect(await $.command.run({ command: 'runners', args: '' } as never)).toEqual({ text: '⚙ local on' })
  const phone = { text: '🟩 ⚙ local on\n/runners help for more' }
  expect(await $.command.run({ command: 'runners', args: 'phone' } as never)).toEqual(phone)
  // Typed bare over Remote Control, where no row draws, it answers with the phone text.
  const bridge = { command: 'runners', args: '', origin: { kind: 'bridge' } }
  expect(await $.command.run(bridge as never)).toEqual(phone)
})

test('/runners with no runners listed says how to add one', async ($, on) => {
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  const answer = (await $.command.run({ command: 'runners', args: '' } as never)) as { text: string }
  expect(answer.text).toContain('No runners listed yet.')
  expect(answer.text).toContain('/runners add <name> <program>')
})

// A machine with no list file yet: the files `/runners add` reads and writes, and what runs. `duringRead`
// runs inside each file read, before it returns: something else acting while the mod waits on it.
function bare(on: On, files: Map<string, string> = new Map(), duringRead?: (path: string) => unknown) {
  const runs: string[][] = []
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/Users/me', OS: 'Windows_NT' })
  const key = (path: string) => path.replaceAll('\\', '/')
  on('fs.read', async ($, e) => {
    const text = files.get(key(e.path))
    await duringRead?.(key(e.path))
    if (text === undefined) throw new Error('ENOENT')
    return { value: text }
  })
  on('fs.write', ($, e) => {
    files.set(key(e.path), e.text)
    return { value: undefined }
  })
  on('fs.list', ($, e) => {
    const dir = `${key(e.path ?? '')}/`
    const names = [...files.keys()].filter(path => path.startsWith(dir)).map(path => path.slice(dir.length))
    return { value: names.map(name => ({ name, kind: 'file', size: 1, mtimeMs: 1, isLink: false })) } as never
  })
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    if (e.argv[0] === 'gh') return { value: { exitCode: 1, stdout: '', stderr: 'no rule' } } as never
    const out = e.argv[0] === 'node' ? '360\n' : e.argv[0] === 'tasklist' ? '"Runner.Listener.exe","1"\r\n' : ''
    return { value: { exitCode: 0, stdout: out, stderr: '' } } as never
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } as never }))
  on('ui.render', () => ({ type: 'Box', props: { key: 'beneath' }, children: [] }) as never)
  return { files, runs, clock }
}

// The test runner has timers; the mod sandbox's types do not list them.
declare function setTimeout(callback: () => void, ms: number): unknown

/** A short real wait: room for other work to go ahead (a bound, never what a test waits on to pass). */
function moment(ms = 100): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

const add = async ($: Engine, args: string) =>
  ((await $.command.run({ command: 'runners', args: `add ${args}` } as never)) as { text: string }).text

test('/runners add lists a runner in the file and draws its row at once', async ($, on) => {
  const { files, runs, clock } = bare(on)
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  expect(await add($, 'ci Runner.Listener,vmmemWSL me/my-game')).toContain('Added "ci" (Runner.Listener, vmmemWSL')
  expect(JSON.parse(files.get(LIST_FILE) ?? '[]')).toEqual([
    { label: 'ci', processes: ['Runner.Listener', 'vmmemWSL'], repo: 'me/my-game' },
  ])
  // The folder is made before the first write.
  expect(runs.some(argv => argv[0] === 'node' && argv.at(-1) === 'C:/Users/me/.claude/mods-data/runners')).toBe(true)
  await clock.advance(1_000)
  const props = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
  const ui = await $.ui.mount({ plugin: 'runners', surface: 'terminal', component: 'AbovePrompt', props })
  expect(await ui.find({ key: 'runner-0' })).toBeDefined()
  // The same name again is refused, in any case.
  expect(await add($, 'CI other')).toBe('A runner named "CI" is already listed.')
})

test('/runners add keeps the entries already in the file and never writes over one it cannot read', async (
  $,
  on,
) => {
  const kept = { label: 'gpu', processes: ['x'], start: ['go'], note: 'mine' }
  const { files } = bare(on, new Map([[LIST_FILE, JSON.stringify([kept])]]))
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  await add($, 'ci Runner.Listener')
  expect(JSON.parse(files.get(LIST_FILE) ?? '[]')).toEqual([kept, { label: 'ci', processes: ['Runner.Listener'] }])
  files.set(LIST_FILE, '{ broken')
  expect(await add($, 'more y')).toContain('not valid JSON')
  expect(files.get(LIST_FILE)).toBe('{ broken')
})

test('a /runners add that comes first after a reload starts the timers once', async ($, on) => {
  const { runs, clock } = bare(on)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  // No session.start: a hot reload skips it, so the command is the first event the module sees.
  await add($, 'ci Runner.Listener')
  await $.turn.start({ turnId: 't' } as never)
  await clock.advance(1_000)
  const checks = () => runs.filter(argv => argv[0] === 'tasklist').length
  const before = checks()
  await clock.advance(60_000)
  expect(checks() - before).toBe(1)
})

test('a /runners add that lands while a reloaded start is still reading the list keeps its runner', async (
  $,
  on,
) => {
  // The add lands during the start's read of the list (which still lacks it) and waits for the start,
  // which holds the read until the add is answered, or a moment if the add waits for it.
  let added: Promise<string> | undefined
  const { clock } = bare(on, new Map(), path => {
    if (path !== LIST_FILE || added) return
    added = add($, 'ci Runner.Listener')
    return Promise.race([added, moment()])
  })
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  expect(await added).toContain('Added "ci"')
  // Still listed at the next check, not only on the row drawn at the add.
  await clock.advance(60_000)
  const props = { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100 } as never
  const ui = await $.ui.mount({ plugin: 'runners', surface: 'terminal', component: 'AbovePrompt', props })
  expect(await ui.find({ key: 'runner-0' })).toBeDefined()
})

test('the check interval in the settings file applies from the start, and a new one takes over', async ($, on) => {
  const manifest = JSON.stringify({ userConfig: { checkSeconds: { type: 'number' } } })
  const file = 'C:/Users/me/.claude/mods-data/runners/settings.json'
  const saved = { 'plugin.json': manifest, [file]: '{"checkSeconds":120}' }
  const { runs, clock } = machine(on, () => true, saved)
  await $.session.start({ cwd: 'C:/Repos/x', surface: 'terminal', isInteractive: true })
  const checks = () => runs.filter(argv => argv[0] === 'tasklist').length
  // The first reading runs at once; the next ones every two minutes.
  await clock.advance(60_000)
  expect(checks()).toBe(1)
  await clock.advance(60_000)
  expect(checks()).toBe(2)
  // A new interval: the old timer ticks once more, then the new one runs.
  await $.command.run({ command: 'runners', args: 'set checkSeconds 60' } as never)
  await clock.advance(120_000)
  expect(checks()).toBe(3)
  await clock.advance(60_000)
  expect(checks()).toBe(4)
})

test('sets naming one disk file show it once, on the last, read while any of them runs', async ($, on) => {
  const shared = [
    { label: 'local', processes: ['Runner.Listener'], wsl: { distro: 'Ubuntu', disk: 'C:/wsl/ext4.vhdx' } },
    { label: 'other', processes: ['not-running'], wsl: { distro: 'Ubuntu', disk: 'c:\\wsl\\EXT4.vhdx' } },
  ]
  const { clock } = wslMachine(on, 'working', undefined, shared)
  await startSession($)
  await clock.advance(1_000)
  expect((await rowNow($)).split('\n')).toEqual([
    '⚙ local on',
    '⚙ other off · shared disk 30.0 GB (12.0 used, trim)',
  ])
})
