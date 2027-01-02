/** One plan window as the budgets row shows it. */
export type PlanWindow = { kind: string; percentUsed: number; resetsAt?: number }

/**
 * Why a request had to write the conversation to the prompt cache again: the lifetime ran out,
 * the cache broke before 5 minutes, it broke between 5 minutes and the expected lifetime (so it
 * lasts only 5), or by design (session start, a reload, a compaction, a model change).
 */
export type CacheMiss = 'expired' | 'early' | 'short' | 'expected'

/** What the first request after a prompt found in the prompt cache, from the API's counts. */
export type CacheCheck = {
  at: number
  /** Tokens it wrote to the cache. */
  resent: number
  /** Absent when the cache was warm. */
  miss?: CacheMiss
}

/** Everything the budgets row draws, read by register.ts and handed to budgets.tsx through session state. */
export type Budgets = {
  /** Unknown until the first response of the context window. */
  tokens?: number
  size: number
  compactsAt?: number
  /**
   * Where a turn's end may compact the session, as a share of `compactsAt`, as the tasks mod publishes it.
   * Absent when that mod publishes none (not loaded, or its line or auto-compaction off) or `compactsAt` is unknown.
   */
  compactLine?: number
  /** When the last compaction of the main conversation ran. */
  compactedAt?: number
  limits: PlanWindow[]
  /** When the prompt cache goes cold: the reported expiry, else the last response plus the cache lifetime. */
  cacheExpiresAt?: number
  /** When Claude Code should compact the idle conversation before the cache goes cold; absent when it would not. */
  idleCompactAt?: number
  /** The last prompt's cache check. */
  cacheCheck?: CacheCheck
  /** The host's UTC offset, as `Date.getTimezoneOffset` gives it. */
  offsetMinutes: number
  planWarnAt: number
  wrapUpAt: number
  cacheWarnMinutes: number
}

/** The settings pane's own state: the last refusal per field. */
export type SettingsView = { errors: Record<string, string>; saved?: Record<string, string> }

/** usage-guard's next wake for this session, as usage-guard publishes it: the part the facts line reads. */
export type UsageGuardWake = { wakeAt: number; isWithPause: boolean }

declare module 'claude-code' {
  interface PluginState {
    /**
     * `freshStart`: the words of the card suggesting a fresh session, until the person dismisses it.
     * `growth`: how long the session `sessionId` has become, as its last turn's end read it; its `reading` is
     * null before the first one. It is shown only while that session is the one on screen.
     * `away`: the day and local time away mode began, null while it is off.
     * `lastReply`: the main conversation's last reply, whichever copy of the module a hot reload left handled it.
     */
    'session-facts': {
      budgets: Budgets | null
      settings: SettingsView | null
      freshStart: string | null
      growth: {
        sessionId: string
        reading: { bytes: number; offset: number; compactions: number; firstAt?: number } | null
      } | null
      away: string | null
      lastReply: { sessionId: string; at: number } | null
    }
    'usage-guard': { wake: UsageGuardWake | null }
    tasks: { compactLine: number | null }
  }
}
