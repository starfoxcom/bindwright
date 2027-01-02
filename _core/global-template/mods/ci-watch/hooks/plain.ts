// A Bash commit or push read word by word under a grammar small enough that the shell reads it the same
// way: bare words of path characters and `@`, whole quoted words holding plain ASCII with nothing that expands
// or escapes, and steps joined by `&&`, `;` or newlines, each a `git commit` or `git push`, a git step
// that moves to no other folder or branch, with no folder of its own, or an `echo`; only a push may name
// one, with `git -C <absolute folder> push`. A step may merge its errors into its output with `2>&1` and
// send that output through `|` to a filter that only reads it, and a comment may end a line. It acts in
// the shell's folder, so no path is ever worked out from the text, apart from the one absolute folder a
// first `cd` step or that `-C` may name. Anything outside the grammar is
// not plain: it may act in another folder or on another branch.

export type Word = { text: string; isQuoted: boolean }
// A step's words, and the separator before it: empty for the first step, else `&&`, `;`, a newline or `|`.
type Step = { words: Word[]; joint: string }

// `||` matches neither a separator nor a word, so it falls outside the grammar.
const SEPARATOR = /[ \t]*(&&|;|\n|\|(?!\|))/y
// A word ends at a blank, a separator or the end, so a quote glued to more text is no word.
const WORD_END = String.raw`(?=[ \t;\n|]|&&|$)`
// Tried only where a word may start, since every word ends before a blank, a separator or the end.
const COMMENT = /[ \t]*#[^\n]*/y
const MERGED_ERRORS = new RegExp(String.raw`[ \t]*2>&1${WORD_END}`, 'y')
// Printable ASCII without the single quote; without the double quote, `$`, `\` and the backtick, plus a `\`
// the shell keeps as it stands, one not before `$`, the backtick, `"`, `\` or a newline (a Windows path).
const SINGLE_QUOTED = String.raw`'([\x20-\x26\x28-\x7e]*)'`
const DOUBLE_QUOTED = String.raw`"((?:[\x20\x21\x23\x25-\x5b\x5d-\x5f\x61-\x7e]|\\(?![$\x60"\\\n]))*)"`
const WORD = new RegExp(String.raw`[ \t]*(?:${SINGLE_QUOTED}|${DOUBLE_QUOTED}|([\w./:=@-]+))${WORD_END}`, 'y')

const PUSH_OPTION = /^(?:-[quv]+|--(?:quiet|verbose|set-upstream))$/
// Options that let a push replace a branch's commits, as after an amend or a rebase. Without one, git's dry run reports
// such an update as rejected, so the dry run takes them too.
const FORCE_OPTION = /^(?:-f|--force|--force-with-lease(?:=[\w./-]+:[0-9a-f]{40})?|--force-if-includes)$/
// The option that makes a push delete the remote branches it names, which git's dry run reports as deletions.
const DELETE_OPTION = /^(?:-d|--delete)$/
const PUSH_NAME = /^\w[\w./-]*$/
// Git steps that stage or read in the shell's folder and leave the branch where it is.
const STAYS_PUT = new Set(['add', 'status', 'log', 'diff', 'show', 'rev-parse'])
// Commands that only read the output piped into them and print part of it.
const FILTERS = new Set(['grep', 'head', 'tail', 'cat'])
// A path from the root, which `cd` takes as it stands: CDPATH applies only to a relative one.
const ABSOLUTE = /^(?:\/|[A-Za-z]:[/\\])/

// `--output`, or a prefix git takes for it, makes log, diff or show write any file, its config included.
function isOutputOption(word: string): boolean {
  const name = word.split('=', 1)[0]!
  return name.length > 3 && '--output'.startsWith(name)
}

// The index right after the match of a sticky `pattern` at `at`, or -1 when it does not match there.
function endOf(pattern: RegExp, command: string, at: number): number {
  pattern.lastIndex = at
  return pattern.test(command) ? pattern.lastIndex : -1
}

// Whether the separator `next` may follow `step`. Newlines after an operator continue it, as in `cmd |⏎grep x`, so
// they leave an empty step's joint as it is; any other separator right after `|` is a syntax error.
function isSeparatorAfter(step: Step, next: string): boolean {
  return step.words.length > 0 || next === '\n' || step.joint !== '|'
}

// The command's steps, an empty one where a separator stands alone, or null when any part of it falls outside
// the grammar. Comments and `2>&1` are dropped, since neither changes what a step does.
function stepsOf(command: string): Step[] | null {
  const steps: Step[] = [{ words: [], joint: '' }]
  let at = 0
  while (at < command.length) {
    SEPARATOR.lastIndex = at
    WORD.lastIndex = at
    const separator = SEPARATOR.exec(command)
    const skipped = separator ? -1 : Math.max(endOf(COMMENT, command, at), endOf(MERGED_ERRORS, command, at))
    const found = separator || skipped >= 0 ? null : WORD.exec(command)
    const last = steps.at(-1)!
    if (separator && !isSeparatorAfter(last, separator[1]!)) {
      return null
    } else if (separator) {
      if (last.words.length > 0 || separator[1] !== '\n') steps.push({ words: [], joint: separator[1]! })
      at = SEPARATOR.lastIndex
    } else if (skipped >= 0) {
      at = skipped
    } else if (found) {
      const quoted = found[1] ?? found[2]
      steps.at(-1)!.words.push({ text: quoted ?? found[3]!, isQuoted: quoted !== undefined })
      at = WORD.lastIndex
    } else if (/^[ \t]*$/.test(command.slice(at))) {
      break
    } else {
      return null
    }
  }
  return isSeparatorAfter(steps.at(-1)!, ';') ? steps : null
}

/**
 * The words of a command that is one plain step, alone or after a first step `cd <absolute folder> &&`, with that
 * folder; null for anything else.
 */
export function lonePlainWords(command: string): { words: Word[]; folder?: string } | null {
  const steps = stepsOf(command)
  if (!steps) return null
  const folder = cdFolder(steps)
  const [step, ...rest] = folder === undefined ? steps : steps.slice(1)
  if (step === undefined || step.words.length === 0 || rest.length > 0) return null
  return folder === undefined ? { words: step.words } : { words: step.words, folder }
}

const isBare = (w: Word | undefined, text: string) => w !== undefined && !w.isQuoted && w.text === text
const isFilter = (w: Word | undefined) => w !== undefined && !w.isQuoted && FILTERS.has(w.text)

// A push takes only a few options and plain names: never a refspec with a colon, a glob or a quote. A step that
// reads a pipe is a filter, and a filter reads only a pipe.
function isPlainStep({ words: [git, verb, ...args], joint }: Step): boolean {
  if (joint === '|' || isFilter(git)) return joint === '|' && isFilter(git)
  if (isBare(git, 'echo')) return true
  if (!isBare(git, 'git')) return false
  if (isBare(verb, 'commit')) return true
  if (verb && !verb.isQuoted && STAYS_PUT.has(verb.text)) return !args.some(a => isOutputOption(a.text))
  const isPushWord = (text: string) =>
    PUSH_OPTION.test(text) || FORCE_OPTION.test(text) || DELETE_OPTION.test(text) || PUSH_NAME.test(text)
  return isBare(verb, 'push') && args.every(a => !a.isQuoted && isPushWord(a.text))
}

// Whether a step runs `git <verb>`: the command is the first word, so `echo push` or `grep commit` is none.
const isGit = ({ words: [git, verb] }: Step, name: string) => isBare(git, 'git') && isBare(verb, name)
const isCommitStep = (step: Step) => isGit(step, 'commit')
const isPushStep = (step: Step) => isGit(step, 'push')
const isCommitOrPush = (step: Step) => isCommitStep(step) || isPushStep(step)
const isForced = (step: Step) => isPushStep(step) && step.words.some(word => FORCE_OPTION.test(word.text))

// The steps that hold words, or null when the command falls outside the grammar.
const wordSteps = (command: string) => stepsOf(command)?.filter(step => step.words.length > 0) ?? null

/**
 * For a plain Bash command that commits or pushes, whether it pushes (false for commits only); null for
 * any other command, whose folder or branch cannot be read from it. A forced push is not plain here: force
 * lets it replace a branch it reaches through settings the folder's config does not show.
 */
export function plainPush(command: string): boolean | null {
  const steps = wordSteps(command)
  if (!steps || !steps.some(isCommitOrPush) || !steps.every(isPlainStep) || steps.some(isForced)) return null
  return steps.some(isPushStep)
}

// A `.` or `..` part, which `cd` resolves by the text and git by the file system, so a symlink sends them apart.
const DOT_PART = /(?:^|[/\\])\.\.?(?:[/\\]|$)/

// The absolute folder of a first step `cd <folder>` that the next step follows only on success, or undefined.
function cdFolder([first, second]: Step[]): string | undefined {
  const [cd, folder, ...rest] = first?.words ?? []
  const isCd = isBare(cd, 'cd') && folder !== undefined && rest.length === 0 && second?.joint === '&&'
  return isCd && ABSOLUTE.test(folder.text) && !DOT_PART.test(folder.text) ? folder.text : undefined
}

// A step `git -C <absolute folder> push ...`, which git runs as a `cd` into that folder would, read as its folder
// and the same step without the option. Any other option before the verb keeps the step as it is.
function withoutGitFolder(step: Step): { step: Step; folder?: string } {
  const [git, option, folder, verb, ...rest] = step.words
  const isGitFolder = isBare(git, 'git') && isBare(option, '-C') && isBare(verb, 'push') && folder !== undefined
  if (!isGitFolder || !ABSOLUTE.test(folder.text) || DOT_PART.test(folder.text)) return { step }
  return { step: { ...step, words: [git!, verb!, ...rest] }, folder: folder.text }
}

const isDryRunWord = (w: Word) => isBare(w, '--dry-run') || isBare(w, '-n')

/**
 * Whether a plain Bash command only pushes dry runs, which send nothing: it commits nothing, and every push in it
 * asks for one. An option that takes a value is not plain, so `-o -n` is no dry run.
 */
export function isDryRunPush(command: string): boolean {
  const all = wordSteps(command)
  if (!all) return false
  const steps = (cdFolder(all) === undefined ? all : all.slice(1)).map(entry => withoutGitFolder(entry).step)
  const pushes = steps.filter(isPushStep)
  if (pushes.length === 0 || steps.some(isCommitStep)) return false
  if (!pushes.every(step => step.words.some(isDryRunWord))) return false
  return steps.every(step => isPlainStep({ ...step, words: step.words.filter(word => !isDryRunWord(word)) }))
}

/**
 * For a plain command with one `git push` step, the names it pushes, its options left out, the force options it
 * gives, whether it deletes those names on the remote, whether a step before it commits, and the folder a first
 * `cd <absolute folder> &&` step, or a `-C <absolute folder>` on the push itself, moves it to; null for any other
 * command, or one that names both.
 */
export function plainPushNames(
  command: string,
): { names: string[]; force: string[]; isDelete: boolean; commitsFirst: boolean; folder?: string } | null {
  const all = wordSteps(command)
  if (!all) return null
  const cd = cdFolder(all)
  const read = (cd === undefined ? all : all.slice(1)).map(withoutGitFolder)
  const named = read.filter(entry => entry.folder !== undefined).map(entry => entry.folder!)
  if (named.length > 1 || (cd !== undefined && named.length > 0)) return null
  const folder = cd ?? named[0]
  const steps = read.map(entry => entry.step)
  const at = steps.findIndex(isPushStep)
  if (at < 0 || !steps.every(isPlainStep) || steps.filter(isPushStep).length !== 1) return null
  const words = steps[at]!.words.slice(2).map(word => word.text)
  const names = words.filter(text => !text.startsWith('-'))
  const force = words.filter(text => FORCE_OPTION.test(text))
  const isDelete = words.some(text => DELETE_OPTION.test(text))
  const commitsFirst = steps.slice(0, at).some(isCommitStep)
  const push = { names, force, isDelete, commitsFirst }
  return folder === undefined ? push : { ...push, folder }
}
