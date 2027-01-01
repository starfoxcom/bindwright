/** One runner of a repo, as GitHub lists it: idle or busy when online, offline otherwise. */
export type RunnerState = { name: string; state: 'busy' | 'idle' | 'offline' }

/** One runner entry's last reading, as the band row shows it. */
export type RunnerView = {
  label: string
  /** The names, without their owner, of the repos the set serves; empty when it lists none. */
  projects?: string[]
  /** Every process the entry names runs here, and GitHub's answer does not rule the set out: an 'offline' one
   * does, past the two minutes after a Start that worked, and after a Start that failed so does 'unsure'. */
  isOn: boolean
  /** Runners GitHub reports online, and how many of those are running a job. */
  online?: number
  busy?: number
  /** 'online': one of the set's runners is. 'offline': every repo lists runners, none online. 'unsure': none
   * online in what could be read, and a repo gave no answer or lists none. Absent: GitHub lists none at all. */
  gitHub?: 'online' | 'offline' | 'unsure'
  /** The runners of the repos the set serves, each repo's list in row order; absent when a read failed. */
  runners?: RunnerState[]
  /** Runs waiting for a runner. */
  queued?: number
  /** The soonest scheduled run on the default branch, ms since the epoch (cron is UTC). */
  nextRun?: number
  /** When a Start that worked was pressed: GitHub reports the runners offline for a minute or two after. */
  startedAt?: number
  /** The last Start press's command failed to launch, exited non-zero or timed out. */
  isStartFailed?: boolean
  /** Stop was pressed while a job ran; the next press stops anyway. */
  isConfirming?: boolean
  /** The WSL virtual disk file's allocated bytes, not its length. */
  diskBytes?: number
  /** The data inside the WSL distro, in bytes (df's Used). */
  usedBytes?: number
  /** The disk file is sparse, so fstrim inside the distro can hand its free space back. */
  isSparse?: boolean
  /** The data inside grew this many bytes over the last full week; negative when it shrank. */
  grewBytes?: number
  /** Another set names the same disk file; the row shows that disk once, on the last set naming it. */
  isDiskShared?: boolean
}

/** The settings pane's own state: the last refusal per field, shown under that field. */
export type SettingsView = {
  errors: Record<string, string>
  /** A save's outcome per field, shown under it until the pane opens again. */
  saved?: Record<string, string>
}

declare module 'claude-code' {
  interface PluginState {
    runners: { view: { rows: RunnerView[] } | null; settings: SettingsView | null }
  }
}
