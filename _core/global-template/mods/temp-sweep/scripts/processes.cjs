// The running Claude Code processes of this user, read from the OS, so a process that writes no session
// record is still seen. Each entry is { pid, startedAt } with startedAt in epoch ms. undefined means the
// listing failed or was not read in full; the caller then judges from the session records alone.
'use strict'

const { spawnSync } = require('child_process')

const TIMEOUT_MS = 20 * 1000
const MAX_BUFFER = 64 * 1024 * 1024
// The program name of Claude Code's native binary: `claude`, or its version, which is both the name of a
// versioned binary and the title Claude Code gives some of its processes. Case-sensitive, so the macOS
// Desktop app's `Claude` and `Claude Helper` do not match.
const CLAUDE_NAME = /^(?:claude(?:\.exe)?|\d+\.\d+\.\d+(?:\.exe)?)$/
// A runtime that runs Claude Code's script rather than the native binary.
const RUNTIME_NAME = /^(?:node|bun)(?:\.exe)?$/
// Claude Code's script in a runtime's command line: the npm package, or an editor extension's bundled copy.
const PACKAGE_FOLDER = String.raw`(?:@anthropic-ai[\\/]claude-code|[\\/]anthropic\.claude-code-[^\\/\s"]*)`
const CLAUDE_SCRIPT = new RegExp(String.raw`${PACKAGE_FOLDER}[\\/][^\s"]*\.m?js(?:["\s]|$)`)
// The Windows Desktop app is a `claude.exe` too: its MSIX package folder or its older per-user install.
const DESKTOP_APP = /\\WindowsApps\\Claude_|\\AnthropicClaude\\/i
// Windows PowerShell writes the console's code page unless told otherwise, which would garble an
// owner name with accents and match no row.
const WINDOWS_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8;',
    'ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter',
    "\"Name='claude.exe' OR Name LIKE '[0-9]%' OR CommandLine LIKE '%claude-code%'\" |",
    'Select-Object ProcessId, Name, ExecutablePath, CommandLine,',
    "@{n='Owner';e={$o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner;",
    "if ($o.ReturnValue -eq 0) { $o.Domain + '\\' + $o.User }}},",
    "@{n='Start';e={$_.CreationDate.ToUniversalTime().ToString('o')}})",
  ].join(' '),
]
// The program name comes last, so a name with spaces (a macOS path) is read whole. One -o per column,
// since POSIX reads everything after a column's `=` as its header.
const PS_NAMES = ['-ww', '-o', 'pid=', '-o', 'lstart=', '-o', 'comm=']
const PS_COMMANDS = ['-ww', '-o', 'pid=', '-o', 'args=']
// One line of the names listing: pid, the start in lstart form (`Fri Dec  2 10:04:29 2026`), the name.
const PS_LINE = /^\s*(\d+)\s+(.+?\d{4})\s*(.*)$/
const COMMAND_LINE = /^\s*(\d+)\s?(.*)$/
const LSTART = /^\w{3} (\w{3}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// This user's Claude Code processes, or undefined when the listing fails, times out or is unparseable.
function listClaudeProcesses(platform = process.platform) {
  if (platform === 'win32') {
    const stdout = runListing('powershell.exe', WINDOWS_ARGS, process.env)
    return stdout === undefined ? undefined : parseWindowsProcesses(stdout, windowsOwner())
  }
  // UTC, so a start in the hour a clock turns back is not read twice.
  const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC0' }
  const user = ['-U', String(process.getuid())]
  const names = runListing('ps', [...user, ...PS_NAMES], env)
  const commands = names === undefined ? undefined : runListing('ps', [...user, ...PS_COMMANDS], env)
  return commands === undefined ? undefined : parsePsProcesses(names, commands)
}

// The standard output of a listing command, or undefined when it cannot run, fails or times out.
function runListing(file, args, env) {
  const options = { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, env }
  const result = spawnSync(file, args, options)
  if (result.error || result.status !== 0) return undefined
  return result.stdout
}

// The `DOMAIN\user` that owns this script, as Win32_Process's GetOwner reports it.
function windowsOwner() {
  return `${process.env.USERDOMAIN ?? ''}\\${process.env.USERNAME ?? ''}`
}

// The Claude Code processes `owner` runs, in the JSON the PowerShell script prints: an array, or one
// bare object where an older PowerShell unrolls a single row. Empty output is no process.
function parseWindowsProcesses(stdout, owner) {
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
    if (String(row?.Owner).toLowerCase() !== owner.toLowerCase() || !isClaudeRow(row)) continue
    const startedAt = typeof row.Start === 'string' ? Date.parse(row.Start) : NaN
    if (!Number.isInteger(row.ProcessId) || !Number.isFinite(startedAt)) return undefined
    found.push({ pid: row.ProcessId, startedAt })
  }
  return found
}

// Whether a Win32_Process row runs Claude Code: its native binary, read from the program's own path and
// not the Desktop app, or a runtime running Claude Code's script.
function isClaudeRow(row) {
  const name = String(row.Name).toLowerCase()
  const commandLine = String(row.CommandLine ?? '')
  if (RUNTIME_NAME.test(name)) return CLAUDE_SCRIPT.test(commandLine)
  if (!CLAUDE_NAME.test(name)) return false
  const program = row.ExecutablePath ?? /^\s*(?:"([^"]*)"|(\S*))/.exec(commandLine).slice(1).join('')
  return !DESKTOP_APP.test(program)
}

// The Claude Code processes in the two ps listings: `names` holds pid, lstart and the program name, and
// `commands` holds pid and command line. A line of any other shape makes the whole listing unreadable.
function parsePsProcesses(names, commands) {
  const commandOf = new Map()
  for (const line of nonEmptyLines(commands)) {
    const match = COMMAND_LINE.exec(line)
    if (!match) return undefined
    commandOf.set(match[1], match[2])
  }
  const found = []
  for (const line of nonEmptyLines(names)) {
    const match = PS_LINE.exec(line)
    if (!match) return undefined
    const [, pid, lstart, program] = match
    if (!isClaudeProgram(program, commandOf.get(pid) ?? '')) continue
    const startedAt = parseLstart(lstart)
    if (startedAt === undefined) return undefined
    found.push({ pid: Number(pid), startedAt })
  }
  return found
}

function nonEmptyLines(text) {
  return text.split(/\r?\n/).filter(line => line.trim() !== '')
}

// Whether a ps program name (a bare name on Linux, possibly a path on macOS) is Claude Code, reading the
// command line only for a runtime, to find Claude Code's script.
function isClaudeProgram(program, commandLine) {
  const name = program.slice(program.lastIndexOf('/') + 1)
  if (RUNTIME_NAME.test(name)) return CLAUDE_SCRIPT.test(commandLine)
  return CLAUDE_NAME.test(name)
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
