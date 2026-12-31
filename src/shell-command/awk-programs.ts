/**
 * Write detection for `awk` invocations.
 *
 * POSIX AWK only writes files via output redirection (`>` / `>>`) on `print`/`printf`
 * statements, via shell pipes (`|` / `|&`), via `system(...)`, or via opaque/in-place flags
 * (`-f`, `-i`, `-l`, `-o`, `-p`). Relational comparisons (`NF > 2`, `$1 >= 10`, `print (a > b)`)
 * read only.
 */

import { combineShellCommandClass, type ShellCommandClass } from "./shell-command-class.js"

const AWK_WRITE_FLAGS = new Set(["-o", "--pretty-print", "-p", "--profile"])
const AWK_WRITE_SHORT = ["-o", "-p"]
const AWK_WRITE_LONG = ["--pretty-print=", "--profile="]
const AWK_OPAQUE_FLAGS = new Set(["-f", "--file", "-E", "--exec", "-i", "--include", "-l", "--load"])
const AWK_OPAQUE_SHORT = ["-f", "-E", "-i", "-l"]
const AWK_OPAQUE_LONG = ["--file=", "--exec=", "--include=", "--load="]
const AWK_VALUE_FLAGS = new Set(["-F", "--field-separator", "-v", "--assign"])
const AWK_SOURCE_FLAGS = new Set(["-e", "--source"])
const AWK_HELP_FLAGS = new Set(["-h", "--help", "-V", "--version"])
const AWK_NON_VALUE_KEYWORDS = new Set(["print", "printf", "return", "if", "while", "for", "in", "else", "do", "delete", "exit"])

function isWriteFlag(arg: string): boolean {
  return (
    AWK_WRITE_FLAGS.has(arg) ||
    AWK_WRITE_LONG.some((p) => arg.startsWith(p)) ||
    AWK_WRITE_SHORT.some((p) => arg.startsWith(p) && arg.length > p.length)
  )
}

function isOpaqueFlag(arg: string): boolean {
  return (
    AWK_OPAQUE_FLAGS.has(arg) ||
    AWK_OPAQUE_LONG.some((p) => arg.startsWith(p)) ||
    AWK_OPAQUE_SHORT.some((p) => arg.startsWith(p) && arg.length > p.length)
  )
}

function skipDoubleQuoted(source: string, start: number): number {
  let i = start + 1
  while (i < source.length) {
    if (source[i] === "\\" && i + 1 < source.length) {
      i += 2
      continue
    }
    if (source[i] === '"') return i + 1
    i++
  }
  return -1
}

function skipRegexLiteral(source: string, start: number): number {
  let i = start + 1
  let inBracket = false
  while (i < source.length) {
    const ch = source[i]
    if (ch === "\\" && i + 1 < source.length) {
      i += 2
      continue
    }
    if (inBracket) {
      if (ch === "]") inBracket = false
    } else if (ch === "[") {
      inBracket = true
    } else if (ch === "/") {
      return i + 1
    }
    i++
  }
  return -1
}

/**
 * Classify one AWK program string into `"read"`, `"write"`, or `"uncertain"`:
 * - `"write"` for `system(`, `>>`, `|&`, shell pipe `|`, or `>` redirection at paren depth 0 inside `print`/`printf`.
 * - `"uncertain"` for unclosed quotes or regexes.
 * - `"read"` otherwise.
 */
export function classifyAwkProgram(source: string): ShellCommandClass {
  let i = 0
  let parenDepth = 0
  let inPrint = false
  let prevTokenWasValue = false

  while (i < source.length) {
    const ch = source[i]
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++
      continue
    }
    if (ch === "#") {
      while (i < source.length && source[i] !== "\n") i++
      continue
    }
    if (ch === "\n" || ch === ";" || ch === "{" || ch === "}") {
      if (parenDepth === 0) inPrint = false
      prevTokenWasValue = false
      i++
      continue
    }
    if (ch === '"') {
      const next = skipDoubleQuoted(source, i)
      if (next < 0) return "uncertain"
      i = next
      prevTokenWasValue = true
      continue
    }
    if (ch === "/" && !prevTokenWasValue) {
      const next = skipRegexLiteral(source, i)
      if (next < 0) return "uncertain"
      i = next
      prevTokenWasValue = true
      continue
    }
    if (ch === "(") {
      parenDepth++
      prevTokenWasValue = false
      i++
      continue
    }
    if (ch === ")" || ch === "]") {
      if (ch === ")" && parenDepth > 0) parenDepth--
      prevTokenWasValue = true
      i++
      continue
    }
    if (ch === ">") {
      if (source[i + 1] === ">") return "write"
      if (source[i + 1] === "=") {
        i += 2
        prevTokenWasValue = false
        continue
      }
      if (inPrint && parenDepth === 0) return "write"
      prevTokenWasValue = false
      i++
      continue
    }
    if (ch === "|") {
      if (source[i + 1] === "&") return "write"
      if (source[i + 1] === "|") {
        i += 2
        prevTokenWasValue = false
        continue
      }
      return "write"
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i++
      const ident = source.slice(start, i)
      if (ident === "system") {
        let j = i
        while (j < source.length && (source[j] === " " || source[j] === "\t")) j++
        if (source[j] === "(") return "write"
      }
      if ((ident === "print" || ident === "printf") && parenDepth === 0) {
        inPrint = true
        prevTokenWasValue = false
        continue
      }
      if (ident === "else" && parenDepth === 0) {
        inPrint = false
        prevTokenWasValue = false
        continue
      }
      prevTokenWasValue = !AWK_NON_VALUE_KEYWORDS.has(ident)
      continue
    }
    if (/[0-9]/.test(ch)) {
      while (i < source.length && /[0-9.]/.test(source[i])) i++
      prevTokenWasValue = true
      continue
    }
    prevTokenWasValue = false
    i++
  }

  return "read"
}

/**
 * Scan one AWK program string for side effects (`system(`, `>>`, `|&`, shell pipe `|`,
 * or `>` redirection at paren depth 0 inside `print`/`printf`). Unclosed quotes/regexes fail closed.
 */
export function awkProgramWrites(source: string): boolean {
  return classifyAwkProgram(source) !== "read"
}

/** Classify an `awk` invocation into `"read"`, `"write"`, or `"uncertain"`. */
export function classifyAwk(args: string[]): ShellCommandClass {
  if (args.some((arg) => AWK_HELP_FLAGS.has(arg))) return "read"
  const sources: string[] = []
  let hasExplicitSource = false
  let endOfFlags = false
  let result: ShellCommandClass = "read"

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!endOfFlags && arg === "--") {
      endOfFlags = true
      continue
    }
    if (!endOfFlags && arg.startsWith("-") && arg !== "-") {
      if (arg === "-i" && args[i + 1] === "inplace") return "write"
      if (arg === "-iinplace" || arg === "--include=inplace") return "write"
      if (isWriteFlag(arg)) return "write"
      if (isOpaqueFlag(arg)) {
        result = combineShellCommandClass(result, "uncertain")
        if (AWK_OPAQUE_FLAGS.has(arg)) i++
        continue
      }
      if (AWK_SOURCE_FLAGS.has(arg)) {
        const next = args[i + 1]
        if (next === undefined) return combineShellCommandClass(result, "uncertain")
        sources.push(next)
        hasExplicitSource = true
        i++
      } else if (arg.startsWith("--source=")) {
        sources.push(arg.slice("--source=".length))
        hasExplicitSource = true
      } else if (arg.startsWith("-e") && arg.length > 2) {
        sources.push(arg.slice(2))
        hasExplicitSource = true
      } else if (AWK_VALUE_FLAGS.has(arg)) {
        i++
      }
      continue
    }
    if (!hasExplicitSource && sources.length === 0) sources.push(arg)
  }

  for (const source of sources) {
    result = combineShellCommandClass(result, classifyAwkProgram(source))
    if (result === "write") return "write"
  }
  return result
}

/** Whether an `awk` invocation may write files or run shell commands. */
export function awkWrites(args: string[]): boolean {
  return classifyAwk(args) !== "read"
}
