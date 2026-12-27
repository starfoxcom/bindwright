// Where ci-watch keeps its files, and each PR's fix rounds, shared by every session.
import type { EngineInterface } from 'claude-code'
import type { Watch } from '../types'
import { firstFailureAt } from './early-lookups'
import { isRound, mayBeRound, recordRound, redStreak, roundOf, ROUNDS_FILE } from './rounds'
import type { PrRounds } from './rounds'
import { givenDir } from './settings'

// The engine's fs makes no missing folders, so the data folder is made through node, once per load.
export const MKDIR_SCRIPT = 'require("fs").mkdirSync(process.argv[1],{recursive:true})'
const madeDirs = new Set<string>()
export async function ensureDir($: EngineInterface, dir: string): Promise<void> {
  if (madeDirs.has(dir)) return
  const { exitCode } = await $.process.run(['node', '-e', MKDIR_SCRIPT, dir], { timeoutMs: 10_000 })
  if (exitCode === 0) madeDirs.add(dir)
}

export async function statePath($: EngineInterface): Promise<string> {
  const configured = givenDir(await $.env.get('CLAUDE_CONFIG_DIR'))
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '.'
  const dir = `${configured ?? `${home}/.claude`}/mods-data/ci-watch`
  return `${dir}/${await $.session.id()}.json`.replaceAll('\\', '/')
}

export async function dataFolder($: EngineInterface): Promise<string> {
  return (await statePath($)).replace(/\/[^/]*$/, '')
}

// The fix-round count (rounds.ts). Each PR's rounds live beside the session files, shared by every session.
async function roundsPath($: EngineInterface): Promise<string> {
  const path = await statePath($)
  return `${path.slice(0, path.lastIndexOf('/'))}/${ROUNDS_FILE}`
}

// Every PR's rounds as the file holds them, each list cut to the entries that are real rounds, so every
// reader gets well-formed rounds whatever another session or a hand edit left in the file.
export async function readRounds($: EngineInterface): Promise<Record<string, PrRounds>> {
  const text = await $.fs.read(await roundsPath($)).catch(() => undefined)
  let all: unknown
  try {
    all = text === undefined ? undefined : JSON.parse(String(text))
  } catch {
    return {}
  }
  if (!all || typeof all !== 'object' || Array.isArray(all)) return {}
  const roundsIn = (pr: unknown) => (pr as Partial<PrRounds> | null)?.rounds
  return Object.fromEntries(Object.entries(all).map(([key, pr]) => {
    const rounds = roundsIn(pr)
    return [key, { rounds: Array.isArray(rounds) ? rounds.filter(isRound) : [] }]
  }))
}

// The PR's rounds changed by `change`, applied to the file as read right before the write, with nothing
// awaited between the two: a round another session wrote meanwhile is the state the change starts from.
async function updateRounds($: EngineInterface, key: string, change: (pr?: PrRounds) => PrRounds) {
  const path = await roundsPath($)
  await ensureDir($, path.slice(0, path.lastIndexOf('/')))
  const all = await readRounds($)
  await $.fs.write(path, JSON.stringify({ ...all, [key]: change(all[key]) }))
}

// Each watch that settled on a pushed head is one round: red when a check failed. A watch that ran out of
// time, whose only failure is a review run that never got to post its review, or whose PR conflicts with its base
// says nothing about the code and is no round. A failed write leaves the count as it was. Returns,
// per PR (as `owner/name#N`) with a red round, when its first failed check finished, for the step back it asks for.
type StepBacks = Map<string, number | undefined>
export async function recordRounds($: EngineInterface, settled: readonly Watch[]): Promise<StepBacks> {
  const stepBacks: StepBacks = new Map()
  for (const w of settled) {
    // A silent watch follows a head someone else pushed: no round of this session's.
    if (!mayBeRound(w) || w.outcome === undefined) continue
    const red = w.outcome === 'failed'
    const key = `${w.repo}#${w.number}`
    const counted = (pr?: PrRounds) => recordRound(pr, w.headSha, red)
    const isCounted = await updateRounds($, key, counted).then(() => true, () => false)
    if (red && isCounted) stepBacks.set(key, await firstFailureAt($, w))
  }
  return stepBacks
}

// The watches as shown, each that may be a round with the round its head is (`roundOf`), from one read
// of the count file. A head the count never records shows no number.
export async function roundsLookup($: EngineInterface): Promise<(watches: Watch[]) => Watch[]> {
  const rounds = await readRounds($)
  const round = (w: Watch) => roundOf(rounds[`${w.repo}#${w.number}`], w.headSha)
  return watches => watches.map(w => (mayBeRound(w) ? { ...w, round: round(w) } : w))
}

export async function redRoundsOf($: EngineInterface, pr: { repo: string; number: number }): Promise<number> {
  return redStreak((await readRounds($))[`${pr.repo}#${pr.number}`])
}
