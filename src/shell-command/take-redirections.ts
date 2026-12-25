/** The redirections of one shell command, taken out of the text that `readShellText` leaves. */

/** A command without its redirections. */
export interface TakenRedirections {
  /** The command without the redirections. */
  readonly command: string
  /** The files the output goes to, without quotes. */
  readonly targets: readonly string[]
}

/** `<>` opens a file for both ways and makes the file when it is missing. */
const OPERATOR = /^(?:(?:\d*|&)(>>|>\||>&|<>|>)|\d*(?:<<<|<&|<))\s*/
const QUOTED = /^(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S])/
const WORD = /^(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\.|[^\s"'<>\\])+/
/** `2>&1`, `>&-` and `2>&1-` name another output, not a file. */
const OTHER_OUTPUT = /^(?:\d+-?|-)$/

/** Take the redirections out; undefined when one of them has a form the check does not know. */
export function takeRedirections(text: string): TakenRedirections | undefined {
  const targets: string[] = []
  let command = ""
  let i = 0
  while (i < text.length) {
    const quoted = QUOTED.exec(text.slice(i))
    if (quoted) {
      command += quoted[0]
      i += quoted[0].length
      continue
    }
    // A digit belongs to the redirection only when it starts a word: `a1>x` writes the word `a1`.
    const startsWord = i === 0 || /[\s"')]/.test(text[i - 1])
    const operator = startsWord || /[<>&]/.test(text[i]) ? OPERATOR.exec(text.slice(i)) : null
    if (!operator) {
      command += text[i++]
      continue
    }
    i += operator[0].length
    const word = WORD.exec(text.slice(i))
    if (!word) return undefined
    i += word[0].length
    const target = word[0].replace(/["']/g, "")
    const namesFile = operator[1] !== undefined && !(operator[1] === ">&" && OTHER_OUTPUT.test(target))
    if (namesFile) targets.push(target)
  }
  return { command: command.trim(), targets }
}
