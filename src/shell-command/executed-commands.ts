/**
 * The commands that a shell command really runs, in the form in which a trigger compares them.
 *
 * rizzstructions matches `commandMatches` against these lines, and reqcoon the step commands of a
 * workflow, so both read a command in the same way.
 */
import { gitSubCommand } from "./git-commands.js"
import { unwrapInvocation, type Invocation } from "./judge-shell-command.js"
import { HEREDOC_WORD, SUBSTITUTION_WORD, innerCommands, readShellText, type ShellText } from "./read-shell-text.js"
import { shellWords, splitShellCommands } from "./split-shell-parts.js"
import { takeRedirections } from "./take-redirections.js"

/** One command that the shell runs. */
export interface RunCommand {
  /** The name of the program; a mere assignment runs none. */
  readonly program?: string
  /** The words of the command, its assignments included. */
  readonly words: readonly string[]
  /** The unwrapped program name and its arguments, when the shell invokes a program. */
  readonly invoked?: readonly string[]
}

/** The programs whose arguments are prose to print or patterns to search for, not executed commands. */
export const TEXT_PROGRAMS: ReadonlySet<string> = new Set([
  "echo",
  "printf",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
])

/** SQL CLIs whose query arguments execute SQL statements (e.g. `psql -c "DROP TABLE ..."`). */
const SQL_PROGRAMS: ReadonlySet<string> = new Set([
  "psql",
  "sqlite3",
  "mysql",
  "mariadb",
  "duckdb",
  "cockroach",
  "clickhouse-client",
])

/** The programs that run a script, which stands in one of their words or in a heredoc. */
const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ssh"])

/** The programs that run a program of a package, with the words that may stand before the name of that program. */
const PACKAGE_RUNNERS: ReadonlyMap<string, readonly string[]> = new Map([
  ["npx", []],
  ["bunx", []],
  ["pnpx", []],
  ["uvx", []],
  ["npm", ["exec", "x"]],
  ["pnpm", ["exec", "dlx"]],
  ["yarn", ["exec", "dlx"]],
  ["bun", ["x"]],
])

/** The programs that run a script file, which stands in the first word behind their flags. */
const SCRIPT_INTERPRETERS: ReadonlySet<string> = new Set(["node", "bun", "deno", "tsx", "python", "python3"])

/** A script file that an interpreter runs. */
const SCRIPT_FILE = /\.(?:[cm]?[jt]s|py)$/

/** The built entry point of a tool: `<tool>/dist/src/cli.js` is the program `<tool>`. */
const BUILT_ENTRY_POINT = /(?:^|\/)([^/]+)\/(?:dist|build|bin)\/(?:[^/]+\/)*(?:cli|index|main)\.[cm]?js$/

/** Git flags whose following argument is prose or a search pattern, not an executed command. */
const GIT_PROSE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--message",
  "--grep",
  "-S",
  "-G",
  "--author",
  "--committer",
  "--format",
  "--pretty",
  "--trailer",
])

/** Git `flag=value` prefixes whose value is prose or a search pattern. */
const GIT_PROSE_PREFIXES: readonly string[] = [
  "--message=",
  "--grep=",
  "--author=",
  "--committer=",
  "--format=",
  "--pretty=",
  "--trailer=",
]

/** Git subcommands where `-m` (or a short flag cluster ending in `m`, e.g. `-am`) takes a message. */
const GIT_MESSAGE_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "commit",
  "tag",
  "notes",
  "merge",
  "stash",
])

/** A script in a script in a script: nobody writes it deeper. */
const DEEPEST_SCRIPT = 3

/**
 * Every command that a shell command runs.
 *
 * The commands of a substitution count, and so do the commands of a script for another shell, as in
 * `ssh box 'docker logs app'`. A text for any other program - the message of a commit, the heredoc
 * of `cat` - runs nothing. A command that the shell cannot read runs nothing either.
 */
export function commandsRunBy(command: string, depth = 0): readonly RunCommand[] {
  const read = depth < DEEPEST_SCRIPT ? readShellText(command) : undefined
  return read ? commandsOf(read, depth) : []
}

function commandsOf(read: ShellText, depth: number): readonly RunCommand[] {
  const heredocs = read.heredocs.map((body) => body.text)
  const own = splitShellCommands(read.text).flatMap((command) => {
    const handedOver = heredocs.splice(0, command.split(HEREDOC_WORD).length - 1)
    const words = shellWords(takeRedirections(command)?.command ?? command)
    const invocation = unwrapInvocation(words)
    if (!invocation) return [{ words }]
    const invoked = [invocation.name, ...invocation.args]
    const scripts = SHELLS.has(invocation.name) ? [...invocation.args.filter((word) => /\s/.test(word)), ...handedOver] : []
    return [{ program: programOf(invocation), words, invoked }, ...scripts.flatMap((script) => commandsRunBy(script, depth + 1))]
  })
  return [...own, ...innerCommands(read).flatMap((inner) => commandsOf(inner, depth))]
}

/**
 * Executed command lines extracted from a shell command for `commandMatches` evaluation.
 *
 * Uses {@link commandsRunBy} so shell comments, heredoc file writes, bare variable assignments,
 * printed/searched text (`TEXT_PROGRAMS`, `git grep`), and quoted prose arguments do not trigger
 * command matchers. SQL CLIs (`SQL_PROGRAMS`) retain their query arguments so destructive SQL
 * patterns (such as `DROP TABLE`) still match.
 *
 * A line names the program and the subcommand, however the command is spelled (SRQ-RIZ-112): the
 * global options of git are left out, and a command whose program stands behind an interpreter, a
 * package runner or a leading option has a second line, as in `wotter update` for
 * `node wotter/dist/src/cli.js update`.
 *
 * Known boundary: commands invoked indirectly inside external script files (e.g.
 * `bash scripts/release.sh`) or inline non-shell interpreters (e.g. `python3 -c`, `node -e`) are
 * not inspected; only the outer interpreter invocation is matched.
 */
export function executedCommandsOf(command: string): readonly string[] {
  const lines: string[] = []
  for (const run of commandsRunBy(command)) {
    if (!run.program) continue
    for (const line of commandLinesOf(run)) {
      if (line.length > 0) lines.push(line)
    }
  }
  return lines
}

function commandLinesOf(run: RunCommand): readonly string[] {
  const program = run.program
  if (!program) return []
  const invoked = run.invoked ?? run.words
  if (invoked.length === 0) return [program]

  const runner = invoked[0]
  if (TEXT_PROGRAMS.has(runner)) return [runner]
  if (SQL_PROGRAMS.has(runner)) {
    return [invoked.filter((word) => !isParserPlaceholder(word)).join(" ")]
  }
  if (runner === "git") return [sanitizeGitWords(invoked).join(" ")]

  const packageWords = normalizedPackageCommand(runner, invoked.slice(1))
  if (packageWords) {
    const pkgBinary = packageWords[0]
    if (TEXT_PROGRAMS.has(pkgBinary)) return [pkgBinary]
    if (SQL_PROGRAMS.has(pkgBinary)) {
      return [packageWords.filter((word) => !isParserPlaceholder(word)).join(" ")]
    }
    const primary = sanitizeCommandWords(invoked).join(" ")
    const normalized = sanitizeCommandWords(packageWords).join(" ")
    return normalized && normalized !== primary ? [primary, normalized] : [primary]
  }

  const primary = sanitizeCommandWords(invoked).join(" ")
  const action = sanitizeCommandWords(actionWords(runner, invoked.slice(1))).join(" ")
  return action === primary ? [primary] : [primary, action]
}

/** The program and its arguments without the interpreter, the path and the options before the subcommand. */
function actionWords(program: string, args: readonly string[]): readonly string[] {
  const first = args.findIndex((arg) => !arg.startsWith("-"))
  if (first === -1) return [program, ...args]
  const script = args[first]
  if (SCRIPT_INTERPRETERS.has(program)) {
    if (!SCRIPT_FILE.test(script)) return [program, ...args]
    const name = BUILT_ENTRY_POINT.exec(script)?.[1] ?? script.replace(/^.*\//, "")
    return actionWords(name, args.slice(first + 1))
  }
  return [program, ...args.slice(first)]
}

function isParserPlaceholder(word: string): boolean {
  return word === SUBSTITUTION_WORD || word === HEREDOC_WORD
}

/** Keep command tokens and flags, dropping shell parser placeholders and quoted multi-word prose. */
function sanitizeCommandWords(words: readonly string[]): string[] {
  return words.filter((word) => !isParserPlaceholder(word) && !/\s/.test(word))
}

/** Sanitize a git invocation by dropping global options, search patterns (`git grep`) and prose flag values. */
function sanitizeGitWords(invoked: readonly string[]): string[] {
  let { sub, rest } = gitSubCommand(invoked.slice(1))
  while (sub?.startsWith("-") && rest.length > 0) ({ sub, rest } = gitSubCommand(rest))
  const args = sub === undefined ? [] : [sub, ...rest]
  if (sub === "grep") return ["git", "grep"]

  const takesMessageFlag = sub !== undefined && GIT_MESSAGE_SUBCOMMANDS.has(sub)
  const kept: string[] = ["git"]
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (isParserPlaceholder(arg)) continue
    if (GIT_PROSE_PREFIXES.some((prefix) => arg.startsWith(prefix))) continue
    if (GIT_PROSE_VALUE_FLAGS.has(arg)) {
      i += 1
      continue
    }
    if (takesMessageFlag && (arg === "-m" || /^-[a-zA-Z]*m$/.test(arg))) {
      kept.push(arg)
      i += 1
      continue
    }
    if (takesMessageFlag && arg.startsWith("-m") && arg.length > 2) {
      kept.push("-m")
      continue
    }
    if (!/\s/.test(arg)) kept.push(arg)
  }
  return kept
}

/** Normalize a package-runner invocation (e.g. `npx --yes @scope/cf@2 deploy` -> `["cf", "deploy"]`). */
function normalizedPackageCommand(runner: string, args: readonly string[]): readonly string[] | undefined {
  const between = PACKAGE_RUNNERS.get(runner)
  if (!between) return undefined

  let index = 0
  if (between.length > 0) {
    while (index < args.length && args[index].startsWith("-")) index += 1
    if (index >= args.length || !between.includes(args[index])) return undefined
    index += 1
  }
  while (index < args.length && args[index].startsWith("-")) {
    const flag = args[index]
    index += 1
    if (flag === "--") break
  }
  if (index >= args.length) return undefined
  const binary = normalizePackageBinary(args[index])
  if (!binary) return undefined
  return [binary, ...args.slice(index + 1)]
}

function normalizePackageBinary(word: string): string {
  return word.replace(/^.*\//, "").replace(/@.*$/, "")
}

/** The program that does the work: `npx --yes @scope/tool@4 list` runs `tool`. */
function programOf({ name, args }: Invocation): string {
  const between = PACKAGE_RUNNERS.get(name)
  if (!between) return name
  const words = args.filter((word) => !word.startsWith("-"))
  const program = between.includes(words[0]) ? words[1] : words[0]
  return program ? normalizePackageBinary(program) || name : name
}
