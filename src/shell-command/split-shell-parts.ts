/** The parts, the commands and the words of the text that `readShellText` leaves of a command. */

import { SUBSTITUTION_WORD } from "./read-shell-text.js"

/** A quoted text, a sign behind a backslash, or a single sign. */
const PIECE = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^']*'|\\[\s\S]|[\s\S]/g

/** One parsed shell word paired with whether its outer shell syntax expands variables or substitutions. */
export interface ShellWord {
  readonly value: string
  /** True when any unquoted or double-quoted segment contains an unescaped `$` or a command substitution marker. */
  readonly hasOuterExpansion: boolean
}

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
  return shellWordDetails(text).map((word) => word.value)
}

/** The words of a command along with whether outer shell expansion applies to each word. */
export function shellWordDetails(text: string): ShellWord[] {
  const words: ShellWord[] = []
  let value = ""
  let hasOuterExpansion = false
  for (const piece of text.match(PIECE) ?? []) {
    if (/^\s$/.test(piece)) {
      if (value) words.push({ value, hasOuterExpansion: hasOuterExpansion || value.includes(SUBSTITUTION_WORD) })
      value = ""
      hasOuterExpansion = false
    } else {
      if (pieceHasOuterExpansion(piece)) hasOuterExpansion = true
      value += withoutQuoting(piece)
    }
  }
  if (value) words.push({ value, hasOuterExpansion: hasOuterExpansion || value.includes(SUBSTITUTION_WORD) })
  return words
}

function pieceHasOuterExpansion(piece: string): boolean {
  if (piece.length > 1 && piece.startsWith("'")) return false
  if (piece.length > 1 && piece.startsWith('"')) {
    const inner = piece.slice(1, -1)
    for (let i = 0; i < inner.length; i += 1) {
      if (inner[i] === "\\") {
        i += 1
        continue
      }
      if (inner[i] === "$") return true
    }
    return false
  }
  if (piece.startsWith("\\")) return false
  return piece === "$"
}

function withoutQuoting(piece: string): string {
  if (piece.length > 1 && piece.startsWith("'")) return piece.slice(1, -1)
  if (piece.length > 1 && piece.startsWith('"')) return piece.slice(1, -1).replace(/\\(["\\$`])/g, "$1")
  // Any other backslash stays: `C:\repo` is a path of Windows.
  return /^\\[\s"']$/.test(piece) ? piece[1] : piece
}
