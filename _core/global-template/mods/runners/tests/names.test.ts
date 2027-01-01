import { expect, test } from 'claude-code/testing'

import { orderRunners, parseRunners } from '../hooks/names'
import type { RunnerState } from '../types'

const idle = (name: string): RunnerState => ({ name, state: 'idle' })

const PARSE_CASES: [name: string, text: string, runners: RunnerState[] | null][] = [
  ['no output is no runners', '', []],
  ['blank output is no runners', '\n', []],
  [
    'an idle and a busy online runner',
    'linux-1\tonline\tfalse\nlinux-2\tonline\ttrue\n',
    [
      { name: 'linux-1', state: 'idle' },
      { name: 'linux-2', state: 'busy' },
    ],
  ],
  [
    'an offline runner is offline whatever its busy field says',
    'win\toffline\ttrue\nmac\toffline\tfalse\n',
    [
      { name: 'win', state: 'offline' },
      { name: 'mac', state: 'offline' },
    ],
  ],
  ['CRLF line ends are read as line ends', 'linux-1\tonline\tfalse\r\n', [{ name: 'linux-1', state: 'idle' }]],
  ['a line without tabs makes the result null', 'linux-1 online false\n', null],
  ['a line with an extra field makes the result null', 'linux-1\tonline\tfalse\textra\n', null],
  ['a line without a name makes the result null', '\tonline\tfalse\n', null],
  ['an unknown status makes the result null', 'linux-1\tbusy\tfalse\n', null],
  ['an online runner without a true or false busy field makes the result null', 'linux-1\tonline\tyes\n', null],
  ['one bad line makes the whole result null', 'linux-1\tonline\tfalse\nlinux-2\n', null],
]

test('the runner list parses one runner per line, or is null on any other shape', () => {
  for (const [name, text, runners] of PARSE_CASES) expect([name, parseRunners(text)]).toEqual([name, runners])
})

const ORDER_CASES: [name: string, names: string[], ordered: string[]][] = [
  ['no runners', [], []],
  ['one runner keeps its whole name', ['linux-1'], ['linux-1']],
  ['numbers compare as numbers', ['linux-10', 'win', 'linux-2', 'linux-1'], ['linux-1', 'linux-2', 'linux-10', 'win']],
  [
    'the start all names share is cut after a separator',
    ['devbox-linux-1', 'devbox-win', 'devbox-linux-2'],
    ['linux-1', 'linux-2', 'win'],
  ],
  ['names sharing a start are cut after it', ['box-review', 'box-code'], ['code', 'review']],
  ['a shared start with no separator after it stays', ['boxcode', 'boxreview'], ['boxcode', 'boxreview']],
  ['a name that starts another keeps its whole name', ['box-2', 'box'], ['box', 'box-2']],
  ['a cut never leaves a name empty', ['box-', 'box-x'], ['box-', 'box-x']],
  ['names are sorted case-insensitively', ['Beta', 'alpha'], ['alpha', 'Beta']],
  ['the shared start ignores case', ['Dev-a', 'dev-b'], ['a', 'b']],
  ['a name is never cut to a bare number', ['box-1', 'box-2'], ['box-1', 'box-2']],
  ['the cut stops before a bare number', ['box-linux-1', 'box-linux-2'], ['linux-1', 'linux-2']],
  ['a dot is a separator too', ['ci.linux', 'ci.win'], ['linux', 'win']],
]

test('runners are ordered by name, and the start all names share is left out', () => {
  for (const [name, names, ordered] of ORDER_CASES) {
    expect([name, orderRunners([names.map(idle)]).map(runner => runner.name)]).toEqual([name, ordered])
  }
})

test('ordering keeps each runner with its state', () => {
  const runners: RunnerState[] = [
    { name: 'b-2', state: 'busy' },
    { name: 'b-1', state: 'offline' },
  ]
  expect(orderRunners([runners])).toEqual([runners[1], runners[0]])
})

test('runners of several repos stay repo by repo, and no two of them end up with one name', () => {
  const repos = [['b-linux-2', 'b-linux-1'], ['a-linux-1', 'a-linux-2']]
  const names = orderRunners(repos.map(repo => repo.map(idle))).map(runner => runner.name)
  expect(names).toEqual(['b-linux-1', 'b-linux-2', 'a-linux-1', 'a-linux-2'])
})
