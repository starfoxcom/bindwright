// The session's event log: one line for each step that starts, keeps or drops a watch, settles it, or sends,
// holds or skips its wake, with the reason, so a wake that never came shows which step lost it. It lives in
// `<session>.log` beside the state file, and every line names the load that wrote it, since a hot reload's
// instances share the file.
import type { EngineInterface } from 'claude-code'

import { INSTANCE } from './owner'
import { statePath } from './store'

/** What happened, as each line names it after the load. */
export type WatchEvent =
  | 'loaded'
  | 'turn'
  | 'watch started'
  | 'watch kept'
  | 'no watch'
  | 'dropped'
  | 'settled'
  | 'wake held'
  | 'wake skipped'
  | 'wake sent'
  | 'wake refused'
  | 'wake carried'
  | 'retired'

/** The PR a line is about: repo, number and, once known, the head it watches. */
export type EventPr = { repo: string; number: number; headSha?: string }

// Past this many bytes the file keeps only its newer half, so a long session never fills the disk.
export const LOG_MAX_BYTES = 256 * 1024

// The engine's fs cannot append, so each line goes through node, which appends in one call and so never
// loses another instance's line: `node -e <script> <file> <line> <max bytes>`.
export const LOG_SCRIPT = [
  'const fs=require("fs");const [file,line,max]=process.argv.slice(1);const nl=String.fromCharCode(10)',
  'fs.appendFileSync(file,line+nl)',
  'if(fs.statSync(file).size>Number(max)){const t=fs.readFileSync(file,"utf8")',
  'fs.writeFileSync(file,t.slice(t.indexOf(nl,t.length-Number(max)/2)+1))}',
].join(';')

/** One line: when (UTC), the load, what happened, the PR at its head, and why. */
export function eventLine(at: number, event: WatchEvent, detail: string, pr?: EventPr): string {
  const head = pr?.headSha ? `@${pr.headSha.slice(0, 7)}` : ''
  const subject = pr ? ` ${pr.repo}#${pr.number}${head}` : ''
  return `${new Date(at).toISOString()} ${INSTANCE} ${event}${subject}: ${detail}`.replace(/\s+/g, ' ')
}

// Lines are written one after another, never awaited by the hook that logs them: a hook never waits on the
// log, and the order in the file is the order they happened.
let writing: Promise<unknown> = Promise.resolve()

/** Adds a line to the session's log. A write that fails loses only its own line. */
export function logEvent($: EngineInterface, event: WatchEvent, detail: string, pr?: EventPr): void {
  const write = async () => {
    const line = eventLine(await $.clock.now(), event, detail, pr)
    const file = (await statePath($)).replace(/\.json$/, '.log')
    await $.process.run(['node', '-e', LOG_SCRIPT, file, line, String(LOG_MAX_BYTES)], { timeoutMs: 10_000 })
  }
  writing = writing.then(write).catch(() => undefined)
}
