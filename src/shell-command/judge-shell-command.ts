/**
 * The judgement of a shell command: `"read"`, `"write"`, or `"uncertain"`.
 *
 * The command is judged by what it does: strictly proven read-only commands and subcommands
 * classify as `"read"`, known mutations and file redirections classify as `"write"`, and
 * everything the check cannot see into — opaque interpreters, shells, remote executors,
 * unparseable syntax, and unlisted binaries — classifies as `"uncertain"` (never silently
 * assumed `"read"`). Boolean `shellCommandWrites` and `commandWrites` remain backward-compatible
 * projections (`!== "read"`).
 */

import { classifyAwk } from "./awk-programs.js"
import { classifyGit, classifyGitEnvironment, gitSubCommand } from "./git-commands.js"
import {
  ASSIGNMENT,
  CASE_INSENSITIVE_READ_ONLY_COMMANDS,
  COMMAND_CLASSIFIERS,
  HELP_FLAGS,
  KNOWN_WRITE_COMMANDS,
  OPAQUE_COMMANDS,
  RATTORNEY_READ_VERBS,
  RATTORNEY_WRITE_GROUPS,
  RATTORNEY_WRITE_VERBS,
  READ_ONLY_COMMANDS,
  READ_ONLY_REQCOON,
  REQCOON_WRITE_VERBS,
  WRAPPER_COMMANDS,
  WRAPPER_VALUE_FLAGS,
} from "./known-commands.js"
import { innerCommands, readShellText, type ShellText } from "./read-shell-text.js"
import { combineShellCommandClass, type ShellCommandClass } from "./shell-command-class.js"
import { shellWordDetails, shellWords, splitShellCommands } from "./split-shell-parts.js"
import { takeRedirections } from "./take-redirections.js"
import { classifyWslCommand, isWslProgram } from "./wsl-commands.js"

export { gitSubCommand }
export type { ShellCommandClass }

/** Says that commands the shell runs one after another never count for the caller. */
type Exemption = (commands: readonly string[]) => boolean

/** Deeper than any text of `env -S` or any setting of git that a person writes. */
const DEEPEST_NESTING = 50

/**
 * Classify a shell command into `"read"`, `"write"`, or `"uncertain"`.
 *
 * - `"read"`: every command and substitution in the text is strictly proven read-only (or exempt).
 * - `"write"`: at least one command, redirection, or substitution performs a known mutation.
 * - `"uncertain"`: no known mutation was found, but at least one part is opaque, unparseable,
 *   too deeply nested, or unrecognized.
 *
 * @param isExempt Gets the commands of the shell command, and those of each substitution, by themselves.
 */
export function classifyShellCommand(command: string, isExempt: Exemption = () => false): ShellCommandClass {
  const read = readShellText(command)
  if (read === undefined) return "uncertain"
  return classifyShellText(read, isExempt, 0)
}

/**
 * Whether a shell command changes something, or runs what nobody can see.
 *
 * Backward-compatible boolean projection of {@link classifyShellCommand}: returns `false` only
 * for proven `"read"` commands, and `true` for both `"write"` and `"uncertain"`.
 */
export function shellCommandWrites(command: string, isExempt: Exemption = () => false): boolean {
  return classifyShellCommand(command, isExempt) !== "read"
}

function classifyShellText(read: ShellText, isExempt: Exemption, depth: number): ShellCommandClass {
  if (depth >= DEEPEST_NESTING) return "uncertain"
  let result: ShellCommandClass = "read"
  for (const one of innerCommands(read)) {
    result = combineShellCommandClass(result, classifyShellText(one, isExempt, depth + 1))
    if (result === "write") return "write"
  }
  const commands = splitShellCommands(read.text)
  if (!isExempt(commands)) {
    for (const command of commands) {
      result = combineShellCommandClass(result, classifyCommand(command, depth, isExempt))
      if (result === "write") return "write"
    }
  }
  return result
}

/** Classify one parsed shell command by its name, its arguments, and its redirections. */
export function classifyCommand(command: string, depth = 0, isExempt: Exemption = () => false): ShellCommandClass {
  const taken = takeRedirections(command)
  if (!taken) return "uncertain"
  if (taken.targets.some((target) => target !== "/dev/null")) return "write"
  const wordDetails = shellWordDetails(taken.command)
  const words = wordDetails.map((word) => word.value)
  const envClass = classifyGitEnvironment(words, depth, DEEPEST_NESTING, (program, nextDepth) =>
    classifyCommand(program, nextDepth),
  )
  if (envClass === "write") return "write"
  const invocation = unwrapInvocation(words)
  if (!invocation) return envClass
  if (invocation.split !== undefined) {
    const innerClass: ShellCommandClass =
      depth >= DEEPEST_NESTING ? "uncertain" : classifyCommand(invocation.split, depth + 1, isExempt)
    return combineShellCommandClass(envClass, innerClass)
  }
  const { name, args, argOffset } = invocation
  if (isWslProgram(name)) {
    const argDetails = argOffset === undefined ? [] : wordDetails.slice(argOffset)
    const wslClass = classifyWslCommand(args, argDetails, depth, DEEPEST_NESTING, {
      judgeScript: (script, nextDepth) => {
        const innerRead = readShellText(script)
        return innerRead === undefined ? "uncertain" : classifyShellText(innerRead, isExempt, nextDepth)
      },
      judgeDirect: (innerName, innerArgs, nextDepth) => classifyDirectInvocation(innerName, innerArgs, nextDepth),
    })
    return combineShellCommandClass(envClass, wslClass)
  }
  return combineShellCommandClass(envClass, classifyDirectInvocation(name, args, depth))
}

/** Whether one command writes, by its name, its arguments and its redirections. */
export function commandWrites(command: string, depth = 0, isExempt: Exemption = () => false): boolean {
  return classifyCommand(command, depth, isExempt) !== "read"
}

function classifyDirectInvocation(name: string, args: string[], depth: number): ShellCommandClass {
  if (name === "command") return "read"
  if (KNOWN_WRITE_COMMANDS.has(name)) return "write"
  if (OPAQUE_COMMANDS.has(name)) return "uncertain"
  if (name === "git") {
    return classifyGit(args, depth, DEEPEST_NESTING, (program, nextDepth) => classifyCommand(program, nextDepth))
  }
  if (name === "rattorney") return classifyRattorney(args)
  if (name === "reqcoon") return classifyReqcoon(args)
  if (name === "sed") return classifySed(args)
  if (name === "awk") return classifyAwk(args)
  const classifier = COMMAND_CLASSIFIERS[name]
  if (classifier) return classifier(args)
  if (READ_ONLY_COMMANDS.has(name) || CASE_INSENSITIVE_READ_ONLY_COMMANDS.has(name.toLowerCase())) return "read"
  return args.some((arg) => HELP_FLAGS.has(arg)) ? "read" : "uncertain"
}

/** A command with the arguments that follow it. */
export interface Invocation {
  /** The name of the command, without the path that leads to it. */
  name: string
  /** The arguments of the command, without the name. */
  args: string[]
  /** Index in the input word list where `args[0]` begins (absent when `split` is set). */
  argOffset?: number
  /** The text of `env -S`, when the wrapper runs the command that the text holds. */
  split?: string
}

function programName(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1)
}

/**
 * The command a line runs, with the wrappers taken off.
 *
 * The wrappers (`timeout`, `time`, `nice`, `env`) run the command that follows them, so the
 * command they wrap decides how the line classifies. `command -v` asks where a command is and
 * changes nothing.
 */
export function unwrapInvocation(words: string[]): Invocation | undefined {
  let i = 0
  while (i < words.length && ASSIGNMENT.test(words[i])) i++
  while (i < words.length) {
    const name = programName(words[i])
    const args = words.slice(i + 1)
    if (!WRAPPER_COMMANDS.has(name)) return { name, args, argOffset: i + 1 }
    if (name === "command" && args.some((a) => a === "-v" || a === "-V")) return { name, args, argOffset: i + 1 }
    if (name === "env") {
      const split = envSplitText(args)
      if (split !== undefined) {
        const inner = shellWords(split)
        if (inner.length === 0) return undefined
        return { name: programName(inner[0]), args: inner.slice(1), split }
      }
    }
    const valueFlags = WRAPPER_VALUE_FLAGS[name] ?? new Set<string>()
    let j = 0
    while (j < args.length && args[j].startsWith("-")) {
      j += valueFlags.has(args[j]) ? 2 : 1
    }
    if (name === "timeout" && j < args.length && /^\d+(\.\d+)?[smh]?$/.test(args[j])) j++
    while (j < args.length && ASSIGNMENT.test(args[j])) j++
    i += 1 + j
  }
  return undefined
}

function envSplitText(args: readonly string[]): string | undefined {
  const values = WRAPPER_VALUE_FLAGS.env ?? new Set<string>()
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === "-S" || arg === "--split-string") return args[i + 1]
    if (arg.startsWith("--split-string=")) return arg.slice("--split-string=".length)
    if (!arg.startsWith("-") || arg === "-") return undefined
    if (values.has(arg)) i += 1
  }
  return undefined
}

function classifyRattorney(args: string[]): ShellCommandClass {
  if (args.length === 0 || args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const group = args[0]
  if (RATTORNEY_WRITE_GROUPS.has(group)) return "write"
  const readVerbs = RATTORNEY_READ_VERBS[group]
  const writeVerbs = RATTORNEY_WRITE_VERBS[group]
  const verb = args[1]
  if (verb === undefined) return readVerbs ? "read" : "uncertain"
  if (readVerbs?.has(verb)) return "read"
  return writeVerbs?.has(verb) ? "write" : "uncertain"
}

function classifyReqcoon(args: string[]): ShellCommandClass {
  const verb = args[0]
  if (verb === undefined) return args.some((a) => HELP_FLAGS.has(a)) ? "read" : "uncertain"
  if (HELP_FLAGS.has(verb) || READ_ONLY_REQCOON.has(verb)) return "read"
  return REQCOON_WRITE_VERBS.has(verb) ? "write" : "uncertain"
}

/**
 * Classify a `sed` invocation:
 * - `-i`, `--in-place`, or combined short flags containing `i` (e.g. `-ni`, `-Ei`) -> `"write"`.
 * - `-f` / `--file` (external script the check cannot inspect) -> `"uncertain"`.
 * - Otherwise -> `"read"`.
 */
export function classifySed(args: string[]): ShellCommandClass {
  let result: ShellCommandClass = "read"
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]
    if (a === "--") break
    if (a === "--in-place" || a.startsWith("--in-place=")) return "write"
    if (a === "--file" || a.startsWith("--file=")) {
      result = combineShellCommandClass(result, "uncertain")
      if (a === "--file") i += 1
      continue
    }
    if (a === "--expression") {
      i += 1
      continue
    }
    if (!a.startsWith("-") || a.startsWith("--") || a === "-") continue
    const chars = a.slice(1)
    for (let c = 0; c < chars.length; c += 1) {
      const ch = chars[c]
      if (ch === "i") return "write"
      if (ch === "f") {
        result = combineShellCommandClass(result, "uncertain")
        if (c === chars.length - 1) i += 1
        break
      }
      if (ch === "e") {
        if (c === chars.length - 1) i += 1
        break
      }
    }
  }
  return result
}

/** Whether a sed command writes or runs an uninspectable script file. */
export function sedWrites(args: string[]): boolean {
  return classifySed(args) !== "read"
}
