import type { SessionMessage } from 'claude-code'

// A compaction keeps the last messages before it, and the transcript shows them again after it, where a kept
// reply's State line would read as the newest one on a phone, which draws no budgets row to correct it. That line is
// relabeled as one from before the compaction, and the rest of the reply stays word for word. A reply with tool calls
// stays as the engine has it, so no tool block is rebuilt. The relabeled reply is built anew rather than copied: a
// message that keeps the engine's `handle` stands as the engine has it, text included, and the engine builds one
// without from its role, text and tool blocks alone.
const CLOSING_STATE = /(^|\n)State: ([^\n]*?)\s*$/

/** The kept message, its closing State line relabeled as from before the compaction at `time` (HH:MM). */
export function withStaleState(message: SessionMessage, time: string): SessionMessage {
  if (message.role !== 'assistant' || message.toolUses.length > 0) return message
  const match = CLOSING_STATE.exec(message.text)
  if (!match) return message
  const text = `${message.text.slice(0, match.index)}${match[1]}State before the ${time} compaction: ${match[2]}`
  return { role: 'assistant', text, toolUses: [] }
}
