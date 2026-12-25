/**
 * The judgement of a shell command: does it change something?
 *
 * The command is judged by what it does: the reads of the Cmoniq tools, the help of a command, a
 * loop of reads, a wrapped read. Everything the check cannot see into - the interpreters, the
 * tools that reach out, the commands it does not know - counts as a write.
 */

import { awkWrites } from "./awk-programs.js"
import {
  ASSIGNMENT,
  CASE_INSENSITIVE_READ_ONLY_COMMANDS,
  COMMAND_WRITE_FORMS,
  GIT_GLOBAL_FLAGS_WITH_VALUE,
  GIT_WRITE_FORMS,
  HELP_FLAGS,
  KNOWN_WRITE_COMMANDS,
  RATTORNEY_READ_VERBS,
  READ_ONLY_COMMANDS,
  READ_ONLY_GIT,
  READ_ONLY_REQCOON,
  WRAPPER_COMMANDS,
  WRAPPER_VALUE_FLAGS,
} from "./known-commands.js"
import { innerCommands, readShellText, type ShellText } from "./read-shell-text.js"
import { shellWords, splitShellCommands } from "./split-shell-parts.js"
import { takeRedirections } from "./take-redirections.js"

/** Says that commands the shell runs one after another never count for the caller. */
type Exemption = (commands: readonly string[]) => boolean

/**
 * Whether a shell command changes something, or runs what nobody can see.
 *
 * @param isExempt Gets the commands of the shell command, and those of each substitution, by themselves.
 */
export function shellCommandWrites(command: string, isExempt: Exemption = () => false): boolean {
  const read = readShellText(command)
  return read === undefined || writes(read, isExempt)
}

function writes(read: ShellText, isExempt: Exemption): boolean {
  const commands = splitShellCommands(read.text)
  return innerCommands(read).some((inner) => writes(inner, isExempt)) || (!isExempt(commands) && commands.some(commandWrites))
}

/** Whether one command writes, by its name, its arguments and its redirections. */
export function commandWrites(command: string): boolean {
  const taken = takeRedirections(command)
  // A redirection of a form nobody knows here may write a file.
  if (!taken || taken.targets.some((target) => target !== "/dev/null")) return true
  const invocation = unwrapInvocation(shellWords(taken.command))
  if (!invocation) return false
  const { name, args } = invocation
  if (name === "command") return false
  if (KNOWN_WRITE_COMMANDS.has(name)) return true
  if (name === "git") return gitWrites(args)
  if (name === "rattorney") return rattorneyWrites(args)
  if (name === "reqcoon") return reqcoonWrites(args)
  if (name === "sed") return sedWrites(args)
  if (name === "awk") return awkWrites(args)
  const form = COMMAND_WRITE_FORMS[name]
  if (form) return form(args)
  if (READ_ONLY_COMMANDS.has(name) || CASE_INSENSITIVE_READ_ONLY_COMMANDS.has(name.toLowerCase())) return false
  // A command the check does not know and that only asks for help changes nothing.
  return !args.some((arg) => HELP_FLAGS.has(arg))
}

/** A command with the arguments that follow it. */
export interface Invocation {
  /** The name of the command, without the path that leads to it. */
  name: string
  /** The arguments of the command, without the name. */
  args: string[]
}

/**
 * The command a line runs, with the wrappers taken off.
 *
 * The wrappers (`timeout`, `time`, `nice`, `env`) run the command that follows them, so the
 * command they wrap decides whether the line writes. `command -v` asks where a command is and
 * changes nothing.
 */
export function unwrapInvocation(words: string[]): Invocation | undefined {
  let i = 0
  while (i < words.length && ASSIGNMENT.test(words[i])) i++
  while (i < words.length) {
    const name = words[i].slice(words[i].lastIndexOf("/") + 1)
    const args = words.slice(i + 1)
    if (!WRAPPER_COMMANDS.has(name)) return { name, args }
    if (name === "command" && args.some((a) => a === "-v" || a === "-V")) return { name, args }
    const valueFlags = WRAPPER_VALUE_FLAGS[name] ?? new Set<string>()
    let j = 0
    while (j < args.length && args[j].startsWith("-")) {
      j += valueFlags.has(args[j]) ? 2 : 1
    }
    // The duration of a timeout stands between the wrapper and the command it runs.
    if (name === "timeout" && j < args.length && /^\d+(\.\d+)?[smh]?$/.test(args[j])) j++
    while (j < args.length && ASSIGNMENT.test(args[j])) j++
    i += 1 + j
  }
  return undefined
}

/** The sub-command of git, with the flags that stand before it left out. */
export function gitSubCommand(args: string[]): { sub?: string; rest: string[] } {
  let i = 0
  while (i < args.length) {
    const arg = args[i]
    if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(arg)) {
      i += 2
      continue
    }
    if (arg === "--no-pager" || (arg.startsWith("--") && arg.includes("="))) {
      i += 1
      continue
    }
    break
  }
  return { sub: args[i], rest: args.slice(i + 1) }
}

/**
 * Whether a git command writes.
 *
 * The flags that stand before the sub-command (`-C`, `-c`, `--no-pager`) are read past: the
 * sub-command decides. `git worktree list` reads, the other forms of `worktree` write.
 */
function gitWrites(args: string[]): boolean {
  const { sub, rest } = gitSubCommand(args)
  if (sub === undefined) return true
  if (HELP_FLAGS.has(sub)) return false
  if (READ_ONLY_GIT.has(sub)) return false
  if (sub === "worktree") return rest[0] !== "list"
  const form = GIT_WRITE_FORMS[sub]
  if (form) return form(rest)
  return true
}

/**
 * Whether a rattorney command writes: only the verbs that read are reads.
 *
 * A group the check does not know writes, because a new verb of the CLI may change the store.
 */
function rattorneyWrites(args: string[]): boolean {
  if (args.length === 0) return false
  if (args.some((arg) => HELP_FLAGS.has(arg))) return false
  const group = args[0]
  const readVerbs = RATTORNEY_READ_VERBS[group]
  if (!readVerbs) return true
  const verb = args[1]
  if (verb === undefined) return false
  return !readVerbs.has(verb)
}

/** Whether a reqcoon command writes: only the verbs that read are reads. */
function reqcoonWrites(args: string[]): boolean {
  const verb = args[0]
  if (verb === undefined) return !args.some((a) => HELP_FLAGS.has(a))
  if (HELP_FLAGS.has(verb)) return false
  return !READ_ONLY_REQCOON.has(verb)
}

/**
 * Whether a sed command writes.
 *
 * `sed -i` edits the file it reads; `-f` / `--file` runs a script the check cannot inspect.
 */
export function sedWrites(args: string[]): boolean {
  return args.some(
    (a) =>
      a === "-i" ||
      a.startsWith("-i.") ||
      a.startsWith("--in-place") ||
      a === "-f" ||
      (a.startsWith("-f") && a.length > 2) ||
      a === "--file" ||
      a.startsWith("--file="),
  )
}
