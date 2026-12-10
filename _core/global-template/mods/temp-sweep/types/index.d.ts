/** One measure or clean of the temp folder: the root, its size and what a clean could free. */
export type TempReading = {
  /** When the reading was taken, ms since the epoch. */
  at: number
  /** The temp root holding this session's folder, or null when none does. */
  root: string | null
  /** Every byte under the root, in bytes. */
  totalBytes: number
  /** The bytes a clean would free: closed sessions idle for the idle days. */
  freeableBytes: number
}

/** The settings pane's own state: the last refusal per field, shown under that field. */
export type SettingsView = {
  errors: Record<string, string>
  /** A save's outcome per field, shown under it until the pane opens again. */
  saved?: Record<string, string>
}

declare module 'claude-code' {
  interface PluginState {
    'temp-sweep': {
      view: { reading: TempReading | null; isCleaning: boolean } | null
      settings: SettingsView | null
    }
  }
}
