/**
 * Judgement of `wsl` / `wsl.exe` invocations for shell write detection.
 *
 * On Windows hosts, read-only inspection often runs through `wsl bash -ic '...'` or
 * `wsl bash -lc '...'`. Unwrap only known-safe WSL flags and `-c` shell invocations whose
 * script has no outer shell expansion; fail closed on unknown flags, interactive shells,
 * extra positional parameters, or unquoted metacharacters.
 */

import type { ShellWord } from "./split-shell-parts.js"

/** WSL flags that consume the following argument and only select execution context. */
const WSL_VALUE_FLAGS = new Set(["-d", "--distribution", "-u", "--user", "--cd", "--shell-type"])

/** WSL flags that end WSL option parsing and begin the inner command directly without a shell. */
const WSL_DIRECT_EXEC_FLAGS = new Set(["-e", "--exec"])

/** WSL help/version flags safe when passed alone. */
const WSL_READ_ONLY_SOLO_FLAGS = new Set(["--help", "-h", "--version", "-v"])

/** Shells unwrapped inside `wsl` when invoked strictly with safe flags and `-c <script>`. */
const WSL_INNER_SHELLS = new Set(["bash", "sh"])

/** Long flags accepted on the inner shell before `-c <script>`. */
const WSL_SAFE_SHELL_LONG_FLAGS = new Set(["--login", "--norc", "--noprofile"])

/** Short flag characters accepted on the inner shell (`-i`, `-l`, `-c` and combinations like `-ic`, `-lc`). */
const WSL_SAFE_SHELL_SHORT_CHARS = new Set(["i", "l", "c"])

/** Shell metacharacters that WSL's default shell would interpret when `-e`/`--exec` is not used. */
const SHELL_METACHAR_PATTERN = /[;&|<>`$\n\r()]/

/** The name of the program that a word starts, without the folder, in the notation of Linux or Windows. */
export function baseProgramName(word: string): string {
  const slash = Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\"))
  return word.slice(slash + 1)
}

/** Whether a command token invokes WSL (`wsl` or `wsl.exe`, case-insensitively with any path). */
export function isWslProgram(word: string): boolean {
  const base = baseProgramName(word).toLowerCase()
  return base === "wsl" || base === "wsl.exe"
}

export interface WslCommandCallbacks {
  readonly judgeScript: (script: string, depth: number) => boolean
  readonly judgeDirect: (name: string, args: string[], depth: number) => boolean
}

/**
 * Whether a `wsl` / `wsl.exe` invocation changes state or executes an uninspectable command.
 */
export function wslCommandWrites(
  args: readonly string[],
  argDetails: readonly ShellWord[],
  depth: number,
  maxDepth: number,
  callbacks: WslCommandCallbacks,
): boolean {
  if (depth >= maxDepth) return true
  if (args.length === 0) return true
  if (args.length === 1 && WSL_READ_ONLY_SOLO_FLAGS.has(args[0])) return false

  let idx = 0
  let directExec = false
  while (idx < args.length) {
    const arg = args[idx]
    if (arg === "--") {
      idx += 1
      break
    }
    if (WSL_DIRECT_EXEC_FLAGS.has(arg)) {
      directExec = true
      idx += 1
      break
    }
    if (WSL_VALUE_FLAGS.has(arg)) {
      if (idx + 1 >= args.length) return true
      idx += 2
      continue
    }
    if (arg.startsWith("--") && arg.includes("=")) {
      const flag = arg.slice(0, arg.indexOf("="))
      if (!WSL_VALUE_FLAGS.has(flag)) return true
      idx += 1
      continue
    }
    if (arg.startsWith("-")) return true
    break
  }

  const innerArgs = args.slice(idx)
  const innerDetails = argDetails.slice(idx)
  if (innerArgs.length === 0) return true

  const innerProgram = baseProgramName(innerArgs[0])
  if (WSL_INNER_SHELLS.has(innerProgram)) {
    return innerShellWrites(innerArgs.slice(1), innerDetails.slice(1), depth, callbacks.judgeScript)
  }

  // Without `-e`/`--exec`, wsl.exe hands arguments to the distro's default shell; refuse if any
  // token carries outer expansion or shell metacharacters that could split or redirect commands.
  if (!directExec) {
    for (let i = 0; i < innerArgs.length; i += 1) {
      if (innerDetails[i]?.hasOuterExpansion || SHELL_METACHAR_PATTERN.test(innerArgs[i])) return true
    }
  }
  return callbacks.judgeDirect(innerProgram, innerArgs.slice(1), depth + 1)
}

function innerShellWrites(
  shellArgs: readonly string[],
  shellDetails: readonly ShellWord[],
  depth: number,
  judgeScript: (script: string, depth: number) => boolean,
): boolean {
  let scriptIndex = -1
  for (let i = 0; i < shellArgs.length; i += 1) {
    const flag = shellArgs[i]
    if (WSL_SAFE_SHELL_LONG_FLAGS.has(flag)) continue
    if (flag.startsWith("-") && !flag.startsWith("--") && flag.length > 1) {
      const chars = flag.slice(1)
      let cCount = 0
      for (const ch of chars) {
        if (!WSL_SAFE_SHELL_SHORT_CHARS.has(ch)) return true
        if (ch === "c") cCount += 1
      }
      if (cCount > 1) return true
      if (cCount === 1) {
        scriptIndex = i + 1
        break
      }
      continue
    }
    return true
  }
  if (scriptIndex < 0 || scriptIndex !== shellArgs.length - 1) return true
  if (shellDetails[scriptIndex]?.hasOuterExpansion) return true
  return judgeScript(shellArgs[scriptIndex], depth + 1)
}
