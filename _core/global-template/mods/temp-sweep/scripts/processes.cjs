// The running Claude Code processes, read from the OS, so a process that writes no session record is
// still seen. Each entry is { pid, startedAt } with startedAt in epoch ms. undefined means the listing
// failed or was not read in full; the caller then judges from the session records alone.
'use strict'

const { spawnSync } = require('child_process')

const TIMEOUT_MS = 20 * 1000
const MAX_BUFFER = 64 * 1024 * 1024
// A ps command line whose executable is Claude Code's native binary: `claude`, or a version under
// `claude/versions/`, given bare, by a path, or by an absolute path that holds spaces. Case-sensitive,
// since the macOS Desktop app and its helpers run as `Claude` and `Claude Helper`.
const CLAUDE_EXECUTABLE = /^(?:(?:\S*|\/.*?)\/)?(?:claude|claude\/versions\/[^\s/]+)(?:\s|$)/
// A runtime running Claude Code's script: the npm package, or an editor extension's bundled copy.
const PACKAGE_FOLDER = String.raw`(?:@anthropic-ai[\\/]claude-code|[\\/]anthropic\.claude-code-[^\\/\s"]*)`
const CLAUDE_SCRIPT = new RegExp(String.raw`${PACKAGE_FOLDER}[\\/][^\s"]*\.m?js(?:["\s]|$)`)
// The Windows Desktop app is a `claude.exe` too: its MSIX package folder or its older per-user install.
const DESKTOP_APP = /\\WindowsApps\\Claude_|\\AnthropicClaude\\/i
const WINDOWS_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  [
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter \"Name='claude.exe'",
    "OR CommandLine LIKE '%claude-code%'\" | Select-Object ProcessId, Name, ExecutablePath, CommandLine,",
    "@{n='Start';e={$_.CreationDate.ToUniversalTime().ToString('o')}})",
  ].join(' '),
]
// -ww: an exported COLUMNS must not cut the command line short.
const PS_ARGS = ['-A', '-ww', '-o', 'pid=,lstart=,args=']
// One ps line: pid, the start in lstart form (`Fri Dec  2 10:04:29 2026`), then the command line.
const PS_LINE = /^\s*(\d+)\s+(.+?\d{4})\s*(.*)$/
const LSTART = /^\w{3} (\w{3}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// The running Claude Code processes, or undefined when the listing fails, times out or is unparseable.
function listClaudeProcesses(platform = process.platform) {
  if (platform === 'win32') {
    const stdout = runListing('powershell.exe', WINDOWS_ARGS, process.env)
    return stdout === undefined ? undefined : parseWindowsProcesses(stdout)
  }
  // UTC, so a start in the hour a clock turns back is not read twice.
  const stdout = runListing('ps', PS_ARGS, { ...process.env, LC_ALL: 'C', TZ: 'UTC0' })
  return stdout === undefined ? undefined : parsePsProcesses(stdout)
}

// The standard output of a listing command, or undefined when it cannot run, fails or times out.
function runListing(file, args, env) {
  const options = { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, env }
  const result = spawnSync(file, args, options)
  if (result.error || result.status !== 0) return undefined
  return result.stdout
}

// The Claude Code processes in the JSON the PowerShell script prints: an array, or one bare object
// where an older PowerShell unrolls a single row. Empty output is no process.
function parseWindowsProcesses(stdout) {
  const text = stdout.trim()
  if (text === '') return []
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') return undefined
  const found = []
  for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isClaudeRow(row)) continue
    const startedAt = typeof row.Start === 'string' ? Date.parse(row.Start) : NaN
    if (!Number.isInteger(row.ProcessId) || !Number.isFinite(startedAt)) return undefined
    found.push({ pid: row.ProcessId, startedAt })
  }
  return found
}

// Whether a Win32_Process row runs Claude Code: a `claude.exe` that is not the Desktop app, or a runtime
// running Claude Code's script.
function isClaudeRow(row) {
  const commandLine = String(row?.CommandLine ?? '')
  if (String(row?.Name).toLowerCase() !== 'claude.exe') return CLAUDE_SCRIPT.test(commandLine)
  return !DESKTOP_APP.test(`${row.ExecutablePath ?? ''} ${commandLine}`)
}

// The Claude Code processes in the lines of `ps -A -ww -o pid=,lstart=,args=`. A line of any other shape
// makes the whole listing unreadable.
function parsePsProcesses(stdout) {
  const found = []
  for (const line of stdout.split(/\r?\n/).filter(text => text.trim() !== '')) {
    const match = PS_LINE.exec(line)
    if (!match) return undefined
    const [, pid, lstart, args] = match
    if (!CLAUDE_EXECUTABLE.test(args) && !CLAUDE_SCRIPT.test(args)) continue
    const startedAt = parseLstart(lstart)
    if (startedAt === undefined) return undefined
    found.push({ pid: Number(pid), startedAt })
  }
  return found
}

// The epoch ms of a ps lstart time printed in UTC, or undefined when it is not one or is out of range.
function parseLstart(text) {
  const match = LSTART.exec(text)
  if (!match) return undefined
  const [, monthName, ...numbers] = match
  const [day, hour, minute, second, year] = numbers.map(Number)
  const month = MONTHS.indexOf(monthName)
  const inRange = month >= 0 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 60
  if (!inRange) return undefined
  return Date.UTC(year, month, day, hour, minute, second)
}

module.exports = { listClaudeProcesses, parseWindowsProcesses, parsePsProcesses }
