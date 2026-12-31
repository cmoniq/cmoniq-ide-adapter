/**
 * Three-class effect judgement for shell commands and shared flag-parsing helpers:
 *
 * - `"read"`: strictly proven read-only inspection or query.
 * - `"write"`: known mutation (file write, redirection, mutating subcommand or in-place flag).
 * - `"uncertain"`: opaque interpreter, remote executor, unparseable syntax, or unknown binary
 *   whose effect cannot be proven statically (fails closed for boolean write checks).
 */
export type ShellCommandClass = "read" | "write" | "uncertain"

/** A 3-class classifier for a single command's argument list. */
export type CommandClassifier = (args: string[]) => ShellCommandClass

/** The flags that ask a command to talk instead of to act. */
export const HELP_FLAGS = new Set(["--help", "-h", "--version"])

/**
 * Combine two shell command classes across a compound command, pipeline, wrapper, or substitution.
 *
 * Lattice order: `"read" < "uncertain" < "write"`. A known mutation dominates uncertain parts,
 * and an uncertain part prevents the whole command from being treated as a proven read.
 */
export function combineShellCommandClass(a: ShellCommandClass, b: ShellCommandClass): ShellCommandClass {
  if (a === "write" || b === "write") return "write"
  if (a === "uncertain" || b === "uncertain") return "uncertain"
  return "read"
}

/**
 * Extract up to `limit` positional tokens from `args`, skipping flags and the values of known
 * value-taking flags. Stops option parsing after `--`.
 */
export function extractPositionals(
  args: readonly string[],
  valueFlags: ReadonlySet<string>,
  limit: number,
): string[] {
  const positionals: string[] = []
  let endOfFlags = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (!endOfFlags && arg === "--") {
      endOfFlags = true
      continue
    }
    if (!endOfFlags && arg.startsWith("-") && arg !== "-") {
      if (valueFlags.has(arg)) i += 1
      continue
    }
    positionals.push(arg)
    if (positionals.length >= limit) break
  }
  return positionals
}

/** Whether any flag in `args` (before `--`) matches a set or prefix list. */
export function hasOptionBeforeDoubleDash(
  args: readonly string[],
  exactFlags: ReadonlySet<string>,
  prefixes: readonly string[] = [],
): boolean {
  for (const arg of args) {
    if (arg === "--") break
    if (exactFlags.has(arg)) return true
    if (prefixes.some((prefix) => arg.startsWith(prefix))) return true
  }
  return false
}
