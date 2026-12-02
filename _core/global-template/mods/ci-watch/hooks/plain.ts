// A Bash commit or push read word by word under a grammar small enough that the shell reads it the same
// way: bare words of path characters, whole quoted words holding plain ASCII with nothing that expands
// or escapes, and steps joined by `&&`, `;` or newlines, each a `git commit` or `git push`, or a git step
// that moves to no other folder or branch, with no folder of its own. It acts in the shell's folder, so no
// path is ever worked out from the text. Anything outside the grammar is not plain: it may act in another
// folder or on another branch.

export type Word = { text: string; isQuoted: boolean }

const SEPARATOR = /[ \t]*(?:&&|;|\n)/y
// A word ends at a blank, a separator or the end, so a quote glued to more text is no word.
const WORD_END = String.raw`(?=[ \t;\n]|&&|$)`
// Printable ASCII without the single quote; without the double quote, `$`, `\` and the backtick, plus a `\`
// the shell keeps as it stands, one not before `$`, the backtick, `"`, `\` or a newline (a Windows path).
const SINGLE_QUOTED = String.raw`'([\x20-\x26\x28-\x7e]*)'`
const DOUBLE_QUOTED = String.raw`"((?:[\x20\x21\x23\x25-\x5b\x5d-\x5f\x61-\x7e]|\\(?![$\x60"\\\n]))*)"`
const WORD = new RegExp(String.raw`[ \t]*(?:${SINGLE_QUOTED}|${DOUBLE_QUOTED}|([\w./:=-]+))${WORD_END}`, 'y')

const PUSH_OPTION = /^(?:-[quv]+|--(?:quiet|verbose|set-upstream))$/
const PUSH_NAME = /^\w[\w./-]*$/
// Git steps that stage or read in the shell's folder and leave the branch where it is.
const STAYS_PUT = new Set(['add', 'status', 'log', 'diff', 'show'])

// `--output`, or a prefix git takes for it, makes log, diff or show write any file, its config included.
function isOutputOption(word: string): boolean {
  const name = word.split('=', 1)[0]!
  return name.length > 3 && '--output'.startsWith(name)
}

// The command's steps as words, an empty step where a separator stands alone, or null when any part of it
// falls outside the grammar.
function stepsOf(command: string): Word[][] | null {
  const steps: Word[][] = [[]]
  let at = 0
  while (at < command.length) {
    SEPARATOR.lastIndex = at
    WORD.lastIndex = at
    const separator = SEPARATOR.exec(command)
    const found = separator ? null : WORD.exec(command)
    if (separator) {
      steps.push([])
      at = SEPARATOR.lastIndex
    } else if (found) {
      const quoted = found[1] ?? found[2]
      steps.at(-1)!.push({ text: quoted ?? found[3]!, isQuoted: quoted !== undefined })
      at = WORD.lastIndex
    } else if (/^[ \t]*$/.test(command.slice(at))) {
      break
    } else {
      return null
    }
  }
  return steps
}

/** The words of a command that is one plain step with no separator at all, or null for anything else. */
export function lonePlainWords(command: string): Word[] | null {
  const steps = stepsOf(command)
  return steps?.length === 1 && steps[0]!.length > 0 ? steps[0]! : null
}

const isBare = (w: Word | undefined, text: string) => w !== undefined && !w.isQuoted && w.text === text

// A push takes only a few options and plain names: never a refspec with a colon, a glob or a quote.
function isPlainStep([git, verb, ...args]: Word[]): boolean {
  if (!isBare(git, 'git')) return false
  if (isBare(verb, 'commit')) return true
  if (verb && !verb.isQuoted && STAYS_PUT.has(verb.text)) return !args.some(a => isOutputOption(a.text))
  return isBare(verb, 'push') && args.every(a => !a.isQuoted && (PUSH_OPTION.test(a.text) || PUSH_NAME.test(a.text)))
}

const isCommitOrPush = (step: Word[]) => isBare(step[1], 'commit') || isBare(step[1], 'push')

/**
 * For a plain Bash command that commits or pushes, whether it pushes (false for commits only); null for
 * any other command, whose folder or branch cannot be read from it.
 */
export function plainPush(command: string): boolean | null {
  const steps = stepsOf(command)?.filter(step => step.length > 0)
  if (!steps || !steps.some(isCommitOrPush) || !steps.every(isPlainStep)) return null
  return steps.some(step => isBare(step[1], 'push'))
}

/**
 * For a plain command with one `git push` step, the names it pushes, its options left out, and whether a step
 * before it commits; null for any other command.
 */
export function plainPushNames(command: string): { names: string[]; commitsFirst: boolean } | null {
  const steps = stepsOf(command)?.filter(step => step.length > 0)
  const at = steps?.findIndex(isPushStep) ?? -1
  if (!steps || at < 0 || !steps.every(isPlainStep) || steps.filter(isPushStep).length !== 1) return null
  const names = steps[at]!.slice(2).map(word => word.text).filter(text => !text.startsWith('-'))
  return { names, commitsFirst: steps.slice(0, at).some(step => isBare(step[1], 'commit')) }
}

const isPushStep = (step: Word[]) => isBare(step[1], 'push')
