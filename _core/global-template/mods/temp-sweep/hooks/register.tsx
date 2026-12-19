import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface as Engine, Register } from 'claude-code'

import type { TempReading } from '../types'
import type { Sweep } from './reading'
import {
  GIB,
  isStale,
  MEASURE_EVERY_MS,
  shownReading,
  parseSweep,
  readReading,
  readingText,
  rowView,
} from './reading'
import { applyFile, givenDir, register as settings, SETTINGS_PANE } from './settings'

// The temp folder's size above the prompt once it reaches warnGB (0, the default, shows it at any size),
// with a button that removes the temp folders of closed sessions idle for idleDays. Every measure and clean
// runs in the background through scripts/sweep.cjs, since the mod's sandbox cannot delete files; the row only
// shows the last reading.

const NAME = 'temp-sweep'
const SWEEP_SCRIPT = 'scripts/sweep.cjs'
// A walk of a large temp folder can take minutes; a run that outlives this keeps the last reading. The
// script stops its own walk before it.
const SWEEP_TIMEOUT_MS = 300_000
const READING_KEY = 'reading'
// When a measure last failed in any session, so a failing walk is not repeated by every session.
const FAILED_KEY = 'failed'
const view = atom({ plugin: 'temp-sweep', key: 'view' } as const, null)

type Mode = 'measure' | 'clean'
type ScriptMode = Mode | 'journal'

const live = {
  idleDays: 3,
  warnGB: 0,
  /** The module's one start (the first clean, then the timer), awaited by the hooks that need it. */
  started: undefined as Promise<void> | undefined,
  /** This session's last reading, for when the shared store cannot be read or written. */
  own: undefined as TempReading | undefined,
  isBusy: false,
  /** True until a clean runs to its end and finds the temp root; the timer cleans instead of measuring
   * while it is true. A clean that fails ends it too, so a clean too long for its timeout is not retried. */
  needsClean: true,
  /** The job asked for while one runs; a clean asked for meanwhile outranks a measure. */
  queued: null as Mode | null,
  /** The session id the last script run was for. Each id gets one try at the journal, so a journal that
   * cannot be written costs one run per id, not one per turn; nothing is deletable without it anyway. */
  journaled: undefined as string | undefined,
}

// A setting that is not a number keeps its default; a smaller one is raised to `minimum`.
function atLeast(minimum: number, value: unknown, fallback: number): number {
  const number = Number(value ?? fallback)
  return Number.isFinite(number) ? Math.max(minimum, number) : fallback
}

// The Claude Code config folder: CLAUDE_CONFIG_DIR when set, else the user's .claude folder.
async function configDir($: Engine): Promise<string> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  return (givenDir(await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`).replace(/\\/g, '/')
}

// Applies the settings file's values. Read here, since an engine handle is never passed into another file.
async function readSettings($: Engine): Promise<void> {
  const settingsPath = `${await configDir($)}/mods-data/${NAME}/settings.json`
  const file = await $.fs.read(settingsPath).catch(() => '')
  const manifest = (dir: string) => $.fs.read(`${$.plugin.root}${dir}/plugin.json`)
  const manifestText = await manifest('/.claude-plugin').catch(() => manifest('').catch(() => ''))
  applyFile(String(file), String(manifestText))
}

// One run of the sweep script for this session; every mode adds the session to the journal first. Its
// stdout, or undefined when the run fails, exits non-zero or times out.
async function scriptRun($: Engine, mode: ScriptMode): Promise<string | undefined> {
  const sessionId = await $.session.id()
  const sessionsDir = `${await configDir($)}/sessions`
  const script = `${$.plugin.root}/${SWEEP_SCRIPT}`
  const argv = ['node', script, mode, sessionId, sessionsDir, String(live.idleDays)]
  live.journaled = sessionId
  const run = await $.process.run(argv, { timeoutMs: SWEEP_TIMEOUT_MS }).catch(() => null)
  return run?.exitCode === 0 ? run.stdout : undefined
}

async function sweepRun($: Engine, mode: Mode): Promise<Sweep | undefined> {
  const stdout = await scriptRun($, mode)
  return stdout === undefined ? undefined : parseSweep(stdout)
}

// A closed session's folder is deleted only when the journal names it, so every id this session takes
// (a new one after /clear) is added as soon as it is seen, whether or not the timer's measure runs. A
// running job journals the id it started with, and runJob checks again when it ends.
async function journalIfNew($: Engine): Promise<void> {
  const sessionId = await $.session.id()
  if (live.isBusy || sessionId === live.journaled) return
  live.journaled = sessionId
  await scriptRun($, 'journal')
}

// The newest reading the shared store holds or this session took, for the row, the command and the timer.
async function knownReading($: Engine): Promise<TempReading | undefined> {
  const stored = readReading(await $.store.get(READING_KEY).catch(() => undefined))
  return shownReading(stored, live.own)
}

// A reading with no root means no temp folder was found: other sessions would take it as fresh and hide
// their row, so only this session keeps it.
async function saveReading($: Engine, reading: TempReading): Promise<void> {
  live.own = reading
  if (reading.root === null) return
  await $.store.set(READING_KEY, reading).catch(() => undefined)
}

// One measure or clean, then the row shows the reading to show, which is a fresher reading of the
// temp folder when this run found none. A failed run keeps the last reading. A reading is stamped with
// the time its run started, so the next 30-minute tick finds it due however long the run took.
// The row always leaves the cleaning state, even when a step before its end state throws.
async function runOnce($: Engine, mode: Mode): Promise<void> {
  if (mode === 'clean') {
    await update($, view, shown => ({ reading: shown?.reading ?? null, isCleaning: true }))
  }
  let reading: TempReading | undefined
  try {
    const startedAt = await $.clock.now()
    const sweep = await sweepRun($, mode)
    if (sweep) {
      await saveReading($, { ...sweep, at: startedAt })
      reading = await knownReading($)
    } else if (mode === 'measure') {
      await $.store.set(FAILED_KEY, startedAt).catch(() => undefined)
    }
    if (mode === 'clean') live.needsClean = sweep?.root === null
  } finally {
    await update($, view, shown => ({ reading: reading ?? shown?.reading ?? null, isCleaning: false }))
  }
}

// One job at a time: a job asked for while one runs waits for it, and runs once after it.
async function runJob($: Engine, mode: Mode): Promise<void> {
  if (live.isBusy) {
    live.queued = (live.queued === 'clean' || mode === 'clean') ? 'clean' : 'measure'
    return
  }
  live.isBusy = true
  let next: Mode | null = mode
  try {
    while (next) {
      live.queued = null
      await runOnce($, next)
      next = live.queued
    }
  } finally {
    live.isBusy = false
  }
  await journalIfNew($)
}

// The timer's measure: skipped while another session's reading, or a measure that failed, is fresh, so
// the sessions mostly share one walk.
async function measureIfStale($: Engine): Promise<void> {
  const known = await knownReading($)
  const failedAt = Number(await $.store.get(FAILED_KEY).catch(() => undefined))
  if (isStale(known, await $.clock.now(), failedAt)) {
    await runJob($, 'measure')
    return
  }
  await journalIfNew($)
  await update($, view, shown => ({ reading: known ?? null, isCleaning: shown?.isCleaning ?? false }))
}

// The timer's job: a clean until one finds the temp root, then a measure.
async function timerJob($: Engine): Promise<void> {
  if (live.needsClean) return runJob($, 'clean')
  return measureIfStale($)
}

// Once per module load: a clean in the background, then the timer. Every caller waits for the one start,
// and a hot reload starts the module over without a session.start.
const start = ($: Engine): Promise<void> => (live.started ??= startOnce($).catch(() => undefined))

async function startOnce($: Engine): Promise<void> {
  // The saved settings first, so the start-up clean runs with them and not the loaded defaults.
  await readSettings($).catch(() => undefined)
  void runJob($, 'clean').catch(() => undefined)
  $.clock.every(MEASURE_EVERY_MS, () => void timerJob($).catch(() => undefined))
}

const HELP = [
  "/temp-sweep: the temp folder's size above the prompt, with a clean-now button when something can be freed.",
  '  /temp-sweep           the last reading as text',
  '  /temp-sweep settings  open the settings pane',
  '  /temp-sweep set       change a setting: set <name> <value>; alone, list them',
  '  /temp-sweep phone     the same as text, for phone chats',
  '  /temp-sweep help      this list',
].join('\n')
const ARGUMENT_HINT = '[help | settings | set | phone]'

// `/temp-sweep [help | settings | phone]`; with no argument, or `phone`, the last reading as text.
async function runCommand($: Engine, args: string): Promise<string> {
  const verb = args.trim().split(/\s+/)[0] ?? ''
  if (verb === 'settings') {
    await $.ui.open({ id: SETTINGS_PANE, title: 'Temp sweep settings', focus: true })
    return 'Opened the temp-sweep settings.'
  }
  if (verb !== '' && verb !== 'phone') return HELP
  return readingText((await knownReading($)) ?? null)
}

async function registerCommand($: Engine): Promise<void> {
  await $.command
    .register({
      name: NAME,
      description: "The temp folder's size and its clean-up. Also: settings, set, phone, help",
      argumentHint: ARGUMENT_HINT,
    })
    .catch(() => undefined)
}

type Ui = Elements['terminal'] | Elements['desktop'] | Elements['vscode']

// The row above the prompt: its text, and the clean button while a clean can run.
function drawRow(ui: Ui, $: Engine, row: { text: string; canClean: boolean }) {
  return (
    <ui.Box key="temp-sweep-row">
      <ui.Text wrap="truncate-end">{row.text}</ui.Text>
      {row.canClean ? (
        <ui.Box marginLeft={1}>
          <ui.Button
            key="temp-sweep-clean"
            label="clean now"
            onPress={() => void runJob($, 'clean').catch(() => undefined)}
          />
        </ui.Box>
      ) : null}
    </ui.Box>
  )
}

export const register: Register = (on, options) => {
  // The settings come from the mod's own file over the loaded options, read again as it changes.
  settings(on, options, values => {
    live.idleDays = atLeast(1, values.idleDays, 3)
    live.warnGB = atLeast(0, values.warnGB, 0)
  })

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await start($)
    await registerCommand($)
    return result
  })
  // Typed with no word over Remote Control, where no row draws: the bare command answers the text too.
  on('command.run', { command: NAME }, async ($, e) => ({ text: await runCommand($, e.args) }))
  // A Desktop session joins its surface after session.start, and a hot reload skips session.start.
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    await start($)
    return result
  })
  on('turn.start', async ($, e, next) => {
    await start($).catch(() => undefined)
    void journalIfNew($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const inner = await next(e)
    const shown = await read($, view)
    const row = e.props.hasSurvey
      ? null
      : rowView(shown?.reading ?? null, live.warnGB * GIB, shown?.isCleaning ?? false)
    if (!row) return inner
    const ui = $.ui.resolve(e) as Ui
    return (
      <ui.Box flexDirection="column">
        {inner}
        {drawRow(ui, $, row)}
      </ui.Box>
    )
  })
}
