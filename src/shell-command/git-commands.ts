/**
 * Three-class classification of `git` invocations and `GIT_CONFIG_KEY_*` / `-c` program hooks.
 */

import {
  ASSIGNMENT,
  GIT_CLASS_FORMS,
  GIT_GLOBAL_FLAGS_WITH_VALUE,
  GIT_WRITE_SUBCOMMANDS,
  READ_ONLY_GIT,
  gitSettingNamesProgram,
} from "./known-commands.js"
import { combineShellCommandClass, HELP_FLAGS, type ShellCommandClass } from "./shell-command-class.js"

/** Callback that classifies a program command named by a git setting (`core.pager`, `core.fsmonitor`, ...). */
export type ClassifyProgram = (command: string, depth: number) => ShellCommandClass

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
 * Classify a git invocation into `"read"`, `"write"`, or `"uncertain"`.
 *
 * Global flags before the sub-command (`-C`, `-c`, `--no-pager`) are read past; any setting that
 * names an executed program is classified alongside the sub-command. Unlisted sub-commands
 * (including custom aliases) stay `"uncertain"`.
 */
export function classifyGit(
  args: string[],
  depth: number,
  maxDepth: number,
  classifyProgram: ClassifyProgram,
): ShellCommandClass {
  const settingClass = classifyGitSettings(args, depth, maxDepth, classifyProgram)
  if (settingClass === "write") return "write"
  const { sub, rest } = gitSubCommand(args)
  if (sub === undefined) return combineShellCommandClass(settingClass, "uncertain")
  if (HELP_FLAGS.has(sub) || READ_ONLY_GIT.has(sub)) return settingClass
  const form = GIT_CLASS_FORMS[sub]
  if (form) return combineShellCommandClass(settingClass, form(rest))
  if (GIT_WRITE_SUBCOMMANDS.has(sub)) return "write"
  return combineShellCommandClass(settingClass, "uncertain")
}

interface GitSetting {
  key: string
  value?: string
}

function classifyGitSettings(
  args: readonly string[],
  depth: number,
  maxDepth: number,
  classifyProgram: ClassifyProgram,
): ShellCommandClass {
  let result: ShellCommandClass = "read"
  for (const setting of gitSettings(args)) {
    if (!gitSettingNamesProgram(setting.key)) continue
    if (setting.value === undefined || depth >= maxDepth) {
      result = combineShellCommandClass(result, "uncertain")
      continue
    }
    result = combineShellCommandClass(result, classifyProgram(setting.value, depth + 1))
    if (result === "write") return "write"
  }
  return result
}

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
    if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(arg)) {
      i += 1
      continue
    }
    if (!arg.startsWith("-")) break
  }
  return settings
}

function readGitSetting(setting: string, fromEnvironment: boolean): GitSetting {
  const at = setting.indexOf("=")
  if (at < 0) return { key: setting }
  const key = setting.slice(0, at)
  return fromEnvironment ? { key } : { key, value: setting.slice(at + 1) }
}

/** Classify `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>` environment assignments that name a program. */
export function classifyGitEnvironment(
  words: readonly string[],
  depth: number,
  maxDepth: number,
  classifyProgram: ClassifyProgram,
): ShellCommandClass {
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
    if (!ASSIGNMENT.test(word)) break
  }
  let result: ShellCommandClass = "read"
  for (const [number, key] of keys) {
    if (!gitSettingNamesProgram(key)) continue
    const value = values.get(number)
    if (value === undefined || depth >= maxDepth) {
      result = combineShellCommandClass(result, "uncertain")
      continue
    }
    result = combineShellCommandClass(result, classifyProgram(value, depth + 1))
    if (result === "write") return "write"
  }
  return result
}
