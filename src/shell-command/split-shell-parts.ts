/** The parts, the commands and the words of the text that `readShellText` leaves of a command. */

/** A quoted text, a sign behind a backslash, or a single sign. */
const PIECE = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^']*'|\\[\s\S]|[\s\S]/g

/** The words of the shell that stand in front of a command. */
const LEADING_KEYWORD = /^(?:do|then|else|elif|if|while|until|!|\{)(?:\s+|$)/
/** The words of the shell that close a block; a redirection may follow them. */
const CLOSING_KEYWORD = /^(?:done|fi|\})(?:\s+|$)/
const LOOP_HEADER = /^(?:for|select)\s+[A-Za-z_]\w*(?:\s+in\b[\s\S]*)?$/

/** The parts between the separators `;`, `&`, `|` and the ends of the lines; the quotes stay. */
export function splitShellParts(text: string): string[] {
  return splitAtSigns(text, ";&|\n")
}

/** The commands of a text: brackets group commands, so they separate them too, and no keyword stays. */
export function splitShellCommands(text: string): string[] {
  return splitAtSigns(text, ";&|\n()")
    .map(withoutKeywords)
    .filter((command) => command !== "")
}

function splitAtSigns(text: string, separators: string): string[] {
  const parts = [""]
  const pieces = text.match(PIECE) ?? []
  pieces.forEach((piece, i) => {
    const before = pieces[i - 1]
    // `&>`, `>&`, `<&` and `>|` belong to a redirection.
    const redirects = piece === "&" ? pieces[i + 1] === ">" || before === ">" || before === "<" : piece === "|" && before === ">"
    if (separators.includes(piece) && !redirects) parts.push("")
    else parts[parts.length - 1] += piece
  })
  return parts.map((part) => part.trim()).filter((part) => part !== "")
}

/** A part of a command without the grammar around it: the words of a condition, a loop and a block. */
export function withoutKeywords(part: string): string {
  let text = part.trim()
  while (LEADING_KEYWORD.test(text)) text = text.replace(LEADING_KEYWORD, "")
  if (LOOP_HEADER.test(text)) return ""
  return text.replace(CLOSING_KEYWORD, "")
}

/** The words of a command, without the quotes that held them together. */
export function shellWords(text: string): string[] {
  const words: string[] = []
  let word = ""
  for (const piece of text.match(PIECE) ?? []) {
    if (/^\s$/.test(piece)) {
      if (word) words.push(word)
      word = ""
    } else word += withoutQuoting(piece)
  }
  if (word) words.push(word)
  return words
}

function withoutQuoting(piece: string): string {
  if (piece.length > 1 && piece.startsWith("'")) return piece.slice(1, -1)
  if (piece.length > 1 && piece.startsWith('"')) return piece.slice(1, -1).replace(/\\(["\\$`])/g, "$1")
  // Any other backslash stays: `C:\repo` is a path of Windows.
  return /^\\[\s"']$/.test(piece) ? piece[1] : piece
}
