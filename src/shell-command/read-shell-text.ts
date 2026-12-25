/**
 * A shell command, read the way the shell reads it.
 *
 * The shell skips comments, joins continued lines, sets the bodies of heredocs aside and runs
 * each substitution as a command of its own. What is left of a command holds words, quotes,
 * separators and redirections only, so the other readers of this folder need to know no more.
 */

/** The word that stands for a substitution in the command around it; no list of reads holds it. */
export const SUBSTITUTION_WORD = "__command_substitution__"

/** The word that stands for the body of a heredoc: `cat <<E` reads as `cat <<<__heredoc_body__`. */
export const HEREDOC_WORD = "__heredoc_body__"

/** The word that stands for an arithmetic expression: a value nobody knows, as its `$` says. */
const ARITHMETIC_WORD = "$__arithmetic__"

/** Deeper than any command somebody writes; without a limit a command could exhaust the stack. */
const DEEPEST_NESTING = 50

/** What the shell reads in a command. */
export interface ShellText {
  /** What is left of the command, with {@link SUBSTITUTION_WORD} in the place of each substitution. */
  readonly text: string
  /** The commands of the substitutions, in the order of their words in the text. */
  readonly inner: readonly ShellText[]
  /** The bodies of the heredocs, in the order of their words in the text. */
  readonly heredocs: readonly HeredocBody[]
}

/** The body of a heredoc; the shell expands the body unless the delimiter was quoted. */
export interface HeredocBody {
  readonly quoted: boolean
  readonly text: string
  /** The commands that the shell runs while it expands the body. */
  readonly inner: readonly ShellText[]
}

/**
 * Read a shell command.
 *
 * Undefined when a quote, a substitution or a heredoc does not close: nobody can see what such a
 * command runs.
 */
export function readShellText(command: string): ShellText | undefined {
  // A command can hold the words of this reader itself, for example when somebody searches for them.
  const source = command.replace(/\r\n/g, "\n").replace(/__(command_substitution|heredoc_body)__/g, "_$1_")
  try {
    return new ShellTextReader(source, 0).readCommands(false)
  } catch (error) {
    if (error instanceof UnreadableCommand) return undefined
    throw error
  }
}

/** The commands that the shell runs for a text before the text itself: in its substitutions and its heredocs. */
export function innerCommands(read: ShellText): readonly ShellText[] {
  return [...read.inner, ...read.heredocs.flatMap((body) => body.inner)]
}

class UnreadableCommand extends Error {}

/** What one reading collected so far. */
interface Collected {
  text: string
  readonly inner: ShellText[]
  readonly heredocs: HeredocBody[]
}

interface WaitingHeredoc {
  readonly delimiter: string
  readonly quoted: boolean
  readonly stripTabs: boolean
}

const BLANK_OR_OPERATOR = /[\s;&|<>()]/
/** The keywords behind which a command still starts, and the two that open and close a `case`. */
const KEYWORD = /(?:case|esac|if|then|elif|else|do|while|until|time|!|\{)(?=[\s;&|<>()]|$)/y
/** The head of `name=(...)`: the brackets behind it hold words, not commands. */
const ARRAY_HEAD = /^[A-Za-z_]\w*(?:\[[^\]\s]*\])?\+?=$/
const HEREDOC_DELIMITER = /(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|<>()])+/y

function nothingYet(): Collected {
  return { text: "", inner: [], heredocs: [] }
}

function withoutQuotes(text: string): string {
  return text.replace(/["\\]/g, "")
}

class ShellTextReader {
  private at = 0
  /** The places where `((` opens two groups and no arithmetic. */
  private readonly groupPlaces = new Set<number>()

  constructor(
    private readonly source: string,
    private depth: number,
  ) {}

  /** The commands up to the bracket that closes a substitution, or up to the end. */
  readCommands(untilBracket: boolean): ShellText {
    return this.nested(() => {
      const read = nothingYet()
      const waiting: WaitingHeredoc[] = []
      let groups = 0
      let cases = 0
      // A comment counts only where a word can start, and a keyword only where a command can.
      let wordStarts = true
      let commandStarts = true
      let wordBegin = 0
      while (this.at < this.source.length) {
        const sign = this.source[this.at]
        if (sign === "#" && wordStarts) {
          this.skipComment()
        } else if (sign === ")" && untilBracket && groups === 0 && cases === 0) {
          if (waiting.length > 0) throw new UnreadableCommand()
          this.at += 1
          return read
        } else if (this.opens("<<<")) {
          read.text += "<<<"
          wordStarts = true
        } else if (this.opens("<<")) {
          waiting.push(this.readHeredocOpener())
          read.text += `<<<${HEREDOC_WORD}`
          wordStarts = commandStarts = false
        } else if (this.opens("<(") || this.opens(">(")) {
          this.readSubstitution(read)
          wordStarts = commandStarts = false
        } else if (wordStarts && this.readArithmetic(read, "((")) {
          commandStarts = false
        } else if (sign === "(" && !wordStarts && ARRAY_HEAD.test(read.text.slice(wordBegin))) {
          this.readArray(read)
        } else if (BLANK_OR_OPERATOR.test(sign)) {
          read.text += this.take(1)
          if (sign === "(" && ++groups > DEEPEST_NESTING) throw new UnreadableCommand()
          if (sign === ")") groups = Math.max(0, groups - 1)
          if (sign === "\n") for (const heredoc of waiting.splice(0)) read.heredocs.push(this.readBody(heredoc))
          if (sign === "<" || sign === ">") commandStarts = false
          else if (sign === "\n" || !/\s/.test(sign)) commandStarts = true
          wordStarts = true
          wordBegin = read.text.length
        } else {
          const keyword: string | undefined = wordStarts && commandStarts ? this.matchHere(KEYWORD) : undefined
          const before = read.text.length
          if (keyword === undefined) this.readWordPiece(read, false)
          else read.text += this.take(keyword.length)
          if (keyword === "case") cases += 1
          if (keyword === "esac") cases = Math.max(0, cases - 1)
          // A continued line leaves nothing behind: the word goes on where it stood.
          if (read.text.length === before) continue
          wordStarts = false
          commandStarts = keyword !== undefined && keyword !== "case" && keyword !== "esac"
        }
      }
      if (untilBracket || waiting.length > 0) throw new UnreadableCommand()
      return read
    })
  }

  /** The commands that the shell runs while it expands the body of a heredoc: quotes are text there. */
  private readExpansionsOnly(): readonly ShellText[] {
    const read = nothingYet()
    while (this.at < this.source.length) if (!this.readExpansion(read, false)) this.at += 1
    return read.inner
  }

  private nested<T>(read: () => T): T {
    if (this.depth >= DEEPEST_NESTING) throw new UnreadableCommand()
    this.depth += 1
    const result = read()
    this.depth -= 1
    return result
  }

  private follows(signs: string): boolean {
    return this.source.startsWith(signs, this.at)
  }

  /** Step over these signs, when they stand here; the shell joins continued lines before it looks. */
  private opens(signs: string): boolean {
    let at = this.at
    for (const sign of signs) {
      if (this.source[at] !== sign) return false
      at += 1
      while (this.source.startsWith("\\\n", at)) at += 2
    }
    this.at = at
    return true
  }

  private take(length: number): string {
    if (this.at >= this.source.length) throw new UnreadableCommand()
    const taken = this.source.slice(this.at, this.at + length)
    this.at += length
    return taken
  }

  private matchHere(pattern: RegExp): string | undefined {
    pattern.lastIndex = this.at
    return pattern.exec(this.source)?.[0]
  }

  private skipComment(): void {
    const end = this.source.indexOf("\n", this.at)
    this.at = end < 0 ? this.source.length : end
  }

  /** The next piece of a word: a quoted text, an expansion or a single sign. */
  private readWordPiece(read: Collected, inDoubleQuotes: boolean): void {
    if (this.follows("'")) this.readSingleQuotes(read, inDoubleQuotes)
    else if (this.follows('"')) this.readDoubleQuotes(read)
    else if (this.opens("$'")) this.readAnsiQuotes(read, inDoubleQuotes)
    else if (this.opens("${")) this.readParameter(read, inDoubleQuotes)
    else if (!inDoubleQuotes && (this.opens("<(") || this.opens(">("))) this.readSubstitution(read)
    else if (!this.readExpansion(read, inDoubleQuotes)) read.text += this.take(1)
  }

  private readSingleQuotes(read: Collected, inDoubleQuotes: boolean): void {
    const end = this.source.indexOf("'", this.at + 1)
    if (end < 0) throw new UnreadableCommand()
    const quoted = this.take(end + 1 - this.at)
    // The shell runs `a` in `"${x:-'$(a)'}"` and not in `"${x#'$(a)'}"`: too fine to tell apart here.
    if (inDoubleQuotes && /`|\$\(/.test(quoted)) throw new UnreadableCommand()
    read.text += quoted
  }

  private readDoubleQuotes(read: Collected): void {
    read.text += this.take(1)
    while (!this.follows('"')) {
      if (this.opens("${")) this.readParameter(read, true)
      else if (!this.readExpansion(read, true)) read.text += this.take(1)
    }
    read.text += this.take(1)
  }

  /** `$'...'`: a backslash keeps a quote from closing it, so the text moves into double quotes. */
  private readAnsiQuotes(read: Collected, inDoubleQuotes: boolean): void {
    let written = ""
    while (!this.follows("'")) written += this.take(this.follows("\\") ? 2 : 1)
    this.at += 1
    if (inDoubleQuotes && /[`$]|\\[xuU0-7]/.test(written)) throw new UnreadableCommand()
    const meant = written.replace(/\\(['"\\])/g, "$1")
    read.text += `"${meant.replace(/[\\"$`]/g, "\\$&")}"`
  }

  /**
   * `${...}`: the separators in it belong to the word, so all but a plain name moves into double
   * quotes. The first `}` outside quotes closes it.
   */
  private readParameter(read: Collected, inDoubleQuotes: boolean): void {
    const inside = nothingYet()
    this.nested(() => {
      while (!this.follows("}")) this.readWordPiece(inside, inDoubleQuotes)
    })
    this.at += 1
    read.inner.push(...inside.inner)
    const isName = /^\w+$/.test(inside.text)
    const text = `\${${isName ? inside.text : withoutQuotes(inside.text)}}`
    read.text += isName || inDoubleQuotes ? text : `"${text}"`
  }

  /** What the shell replaces everywhere but in single quotes; false when the next sign is plain text. */
  private readExpansion(read: Collected, inDoubleQuotes: boolean): boolean {
    if (this.follows("\\")) {
      const pair = this.take(2)
      // Behind the last sign of a command there is nothing a backslash could change.
      if (pair !== "\\\n") read.text += pair === "\\" ? "\\\\" : pair
      return true
    }
    if (this.follows("$$")) {
      // The number of the process: its second sign opens nothing.
      read.text += this.take(2)
      return true
    }
    if (this.readArithmetic(read, "$((")) return true
    if (this.opens("$(")) this.readSubstitution(read)
    else if (this.follows("`")) this.readBackticks(read, inDoubleQuotes)
    else return false
    return true
  }

  /** `$(...)`, `<(...)` or `>(...)`: the commands in it run on their own. */
  private readSubstitution(read: Collected): void {
    read.text += SUBSTITUTION_WORD
    read.inner.push(this.readCommands(true))
  }

  /** `` `...` `` runs like `$(...)`, after the shell took one level of backslashes away. */
  private readBackticks(read: Collected, inDoubleQuotes: boolean): void {
    let written = ""
    this.at += 1
    while (!this.follows("`")) written += this.take(this.follows("\\") ? 2 : 1)
    this.at += 1
    const command = written.replace(inDoubleQuotes ? /\\([$`\\"])/g : /\\([$`\\])/g, "$1")
    read.text += SUBSTITUTION_WORD
    read.inner.push(new ShellTextReader(command, this.depth).readCommands(false))
  }

  /** `$((...))` or `((...))`; false when the brackets hold commands, as in `((ls) | wc)`. */
  private readArithmetic(read: Collected, opener: "$((" | "(("): boolean {
    const start = this.at
    if (this.groupPlaces.has(start) || !this.opens(opener)) return false
    const inside = nothingYet()
    const closed = this.nested(() => {
      let brackets = 0
      while (this.at < this.source.length) {
        if (brackets === 0 && this.opens("))")) return true
        if (brackets === 0 && this.follows(")")) return false
        if (this.follows("(")) brackets += 1
        if (this.follows(")")) brackets -= 1
        if (!this.readExpansion(inside, false)) this.at += 1
      }
      return false
    })
    if (!closed) {
      // Remembered, so that groups inside groups are not tried again and again.
      this.groupPlaces.add(start)
      this.at = start
      return false
    }
    // `((...))` changes nothing but variables, like the command `true`.
    read.text += (opener === "((" ? "true " : "") + ARITHMETIC_WORD + SUBSTITUTION_WORD.repeat(inside.inner.length)
    read.inner.push(...inside.inner)
    return true
  }

  /** `name=(...)`: a list of words, so it becomes one quoted word. */
  private readArray(read: Collected): void {
    this.at += 1
    const list = this.readCommands(true)
    if (list.heredocs.length > 0) throw new UnreadableCommand()
    read.text += `"${withoutQuotes(list.text)}"`
    read.inner.push(...list.inner)
  }

  private readHeredocOpener(): WaitingHeredoc {
    const stripTabs = this.opens("-")
    while (this.follows(" ") || this.follows("\t")) this.at += 1
    const word = this.matchHere(HEREDOC_DELIMITER)
    if (word === undefined) throw new UnreadableCommand()
    this.at += word.length
    return { delimiter: word.replace(/\\([\s\S])|["']/g, "$1"), quoted: /["'\\]/.test(word), stripTabs }
  }

  private readBody({ delimiter, quoted, stripTabs }: WaitingHeredoc): HeredocBody {
    const lines: string[] = []
    while (this.at < this.source.length) {
      const written = this.takeBodyLine(quoted)
      const line = stripTabs ? written.replace(/^\t+/, "") : written
      if (line === delimiter) {
        const text = lines.join("\n")
        return { quoted, text, inner: quoted ? [] : new ShellTextReader(text, this.depth).readExpansionsOnly() }
      }
      lines.push(line)
    }
    throw new UnreadableCommand()
  }

  /** The next line of a body; the shell joins continued lines only where it expands the body. */
  private takeBodyLine(quoted: boolean): string {
    let line = ""
    for (;;) {
      const end = this.source.indexOf("\n", this.at)
      line += this.source.slice(this.at, end < 0 ? this.source.length : end)
      this.at = end < 0 ? this.source.length : end + 1
      const continues = !quoted && end >= 0 && /(?:^|[^\\])(?:\\\\)*\\$/.test(line)
      if (!continues) return line
      line = line.slice(0, -1)
    }
  }
}
