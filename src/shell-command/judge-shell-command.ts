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
  gitSettingNamesProgram,
} from "./known-commands.js"
import { innerCommands, readShellText, type ShellText } from "./read-shell-text.js"
import { shellWordDetails, shellWords, splitShellCommands } from "./split-shell-parts.js"
import { takeRedirections } from "./take-redirections.js"
import { isWslProgram, wslCommandWrites } from "./wsl-commands.js"

/** Says that commands the shell runs one after another never count for the caller. */
type Exemption = (commands: readonly string[]) => boolean

/** Deeper than any text of `env -S` or any setting of git that a person writes. */
const DEEPEST_NESTING = 50

/**
 * Whether a shell command changes something, or runs what nobody can see.
 *
 * @param isExempt Gets the commands of the shell command, and those of each substitution, by themselves.
 */
export function shellCommandWrites(command: string, isExempt: Exemption = () => false): boolean {
  const read = readShellText(command)
  return read === undefined || writes(read, isExempt, 0)
}

function writes(read: ShellText, isExempt: Exemption, depth: number): boolean {
  if (depth >= DEEPEST_NESTING) return true
  const commands = splitShellCommands(read.text)
  const inner = innerCommands(read).some((one) => writes(one, isExempt, depth + 1))
  return inner || (!isExempt(commands) && commands.some((command) => commandWrites(command, depth, isExempt)))
}

/** Whether one command writes, by its name, its arguments and its redirections. */
export function commandWrites(command: string, depth = 0, isExempt: Exemption = () => false): boolean {
  const taken = takeRedirections(command)
  // A redirection of a form nobody knows here may write a file.
  if (!taken || taken.targets.some((target) => target !== "/dev/null")) return true
  const wordDetails = shellWordDetails(taken.command)
  const words = wordDetails.map((word) => word.value)
  // A setting of git in the environment of the command runs a program, as a setting on the
  // command does.
  if (gitEnvironmentRunsProgram(words, depth)) return true
  const invocation = unwrapInvocation(words)
  if (!invocation) return false
  // `env -S` runs the command of its text; the text is read as a shell reads it.
  if (invocation.split !== undefined) {
    return depth >= DEEPEST_NESTING || commandWrites(invocation.split, depth + 1, isExempt)
  }
  const { name, args, argOffset } = invocation
  if (isWslProgram(name)) {
    const argDetails = argOffset === undefined ? [] : wordDetails.slice(argOffset)
    return wslCommandWrites(args, argDetails, depth, DEEPEST_NESTING, {
      judgeScript: (script, nextDepth) => {
        const innerRead = readShellText(script)
        return innerRead === undefined || writes(innerRead, isExempt, nextDepth)
      },
      judgeDirect: (innerName, innerArgs, nextDepth) => judgeDirectInvocation(innerName, innerArgs, nextDepth),
    })
  }
  return judgeDirectInvocation(name, args, depth)
}

function judgeDirectInvocation(name: string, args: string[], depth: number): boolean {
  if (name === "command") return false
  if (KNOWN_WRITE_COMMANDS.has(name)) return true
  if (name === "git") return gitWrites(args, depth)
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
  /** Index in the input word list where `args[0]` begins (absent when `split` is set). */
  argOffset?: number
  /** The text of `env -S`, when the wrapper runs the command that the text holds. */
  split?: string
}

/** The name of a program, without the path that leads to it. */
function programName(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1)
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
    const name = programName(words[i])
    const args = words.slice(i + 1)
    if (!WRAPPER_COMMANDS.has(name)) return { name, args, argOffset: i + 1 }
    if (name === "command" && args.some((a) => a === "-v" || a === "-V")) return { name, args, argOffset: i + 1 }
    // `env -S` holds the command in its text: `env -S "rm x"` runs `rm` with the argument `x`.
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
    // The duration of a timeout stands between the wrapper and the command it runs.
    if (name === "timeout" && j < args.length && /^\d+(\.\d+)?[smh]?$/.test(args[j])) j++
    while (j < args.length && ASSIGNMENT.test(args[j])) j++
    i += 1 + j
  }
  return undefined
}

/**
 * The text of `env -S`, when the command runs the program of that text.
 *
 * The option stands before the command of `env`; a word that is not an option ends the search.
 */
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
 *
 * A setting that names a program decides by itself: git runs the program, and the check cannot
 * see into it.
 */
function gitWrites(args: string[], depth = 0): boolean {
  if (gitSettingRunsProgram(args, depth)) return true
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
 * Whether a setting of git names a program that writes.
 *
 * The program of the setting is read as a shell reads a command: a program the check knows to
 * read reads, every other program writes, because nobody can see what it does. A setting whose
 * value stands in an environment variable names a program nobody can see.
 */
function gitSettingRunsProgram(args: readonly string[], depth: number): boolean {
  for (const setting of gitSettings(args)) {
    if (!gitSettingNamesProgram(setting.key)) continue
    if (setting.value === undefined) return true
    if (depth >= DEEPEST_NESTING) return true
    if (commandWrites(setting.value, depth + 1)) return true
  }
  return false
}

/** A setting of git: its key, and its value when the command holds it. */
interface GitSetting {
  /** The name of the setting, without its value. */
  key: string
  /** The value of the setting; undefined when it stands in an environment variable. */
  value?: string
}

/** The settings of git that the command carries, in the order of their words. */
function gitSettings(args: readonly string[]): GitSetting[] {
  const settings: GitSetting[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === "-c" || arg === "--config-env") {
      const setting = args[i + 1]
      if (setting !== undefined) settings.push(readGitSetting(setting, arg === "--config-env"))
      i += 1
      continue
    }
    if (arg.startsWith("--config-env=")) {
      settings.push(readGitSetting(arg.slice("--config-env=".length), true))
      continue
    }
    // The value of a flag that stands before the sub-command belongs to that flag.
    if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(arg)) {
      i += 1
      continue
    }
    // The sub-command starts at the first word that is not a flag.
    if (!arg.startsWith("-")) break
  }
  return settings
}

/** Read one setting of git; the value of `--config-env` stands in an environment variable. */
function readGitSetting(setting: string, fromEnvironment: boolean): GitSetting {
  const at = setting.indexOf("=")
  if (at < 0) return { key: setting }
  const key = setting.slice(0, at)
  return fromEnvironment ? { key } : { key, value: setting.slice(at + 1) }
}

/**
 * Whether the environment of the command sets a setting of git that names a program.
 *
 * `GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=myhook git status` sets the setting the
 * same way `-c` does, so the program of the setting is read as the program of a setting is read.
 */
function gitEnvironmentRunsProgram(words: readonly string[], depth: number): boolean {
  const keys = new Map<string, string>()
  const values = new Map<string, string>()
  for (const word of words) {
    const at = word.indexOf("=")
    if (at < 0) break
    const name = word.slice(0, at)
    const value = word.slice(at + 1)
    const key = /^GIT_CONFIG_KEY_(\d+)$/.exec(name)
    if (key) {
      keys.set(key[1], value)
      continue
    }
    const setting = /^GIT_CONFIG_VALUE_(\d+)$/.exec(name)
    if (setting) {
      values.set(setting[1], value)
      continue
    }
    // The assignments of the environment stand before the command; another word ends them.
    if (!ASSIGNMENT.test(word)) break
  }
  for (const [number, key] of keys) {
    if (!gitSettingNamesProgram(key)) continue
    const value = values.get(number)
    if (value === undefined) return true
    if (depth >= DEEPEST_NESTING) return true
    if (commandWrites(value, depth + 1)) return true
  }
  return false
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
