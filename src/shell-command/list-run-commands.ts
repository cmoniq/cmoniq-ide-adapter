/**
 * The commands that a shell text runs, for a guard that looks for one of them.
 *
 * A text that a command only prints, searches or saves is one word of that command, so the guard
 * does not take it for a command of its own.
 */
import { SCRIPT_SHELLS } from "./known-commands.js"
import { HEREDOC_WORD, innerCommands, readShellText, type ShellText } from "./read-shell-text.js"
import { shellWords, splitShellCommands } from "./split-shell-parts.js"
import { takeRedirections } from "./take-redirections.js"
import { baseProgramName } from "./wsl-commands.js"

/** The programs that run a script, which stands in one of the words behind them or in a heredoc. */
const SCRIPT_RUNNERS: ReadonlySet<string> = new Set([...SCRIPT_SHELLS, "ssh", "eval", "env"])

/** A script in a script in a script: nobody writes it deeper. */
const DEEPEST_SCRIPT = 3

/** Everything that cannot be a part of a word such as `settings`, `--approve-settings` or a path. */
const BETWEEN_WORDS = /[^\w./@-]+/

/**
 * The words of every command that a shell text runs.
 *
 * The commands of a substitution count, and so do the commands of a script for another shell, as in
 * `bash -lc "cd app && npm test"`. A text that the reader cannot read counts as one command with all
 * of its words: a guard that does not understand a text must not overlook a command in it.
 */
export function listRunCommands(text: string, depth = 0): readonly (readonly string[])[] {
  const read = depth < DEEPEST_SCRIPT ? readShellText(text) : undefined
  return read === undefined ? [text.split(BETWEEN_WORDS)] : commandsOf(read, depth)
}

/** The commands of a text that is read, and the commands of its substitutions. */
function commandsOf(read: ShellText, depth: number): readonly (readonly string[])[] {
  const heredocs = read.heredocs.map((heredoc) => heredoc.text)
  const own = splitShellCommands(read.text).flatMap((command) => {
    const handedOver = heredocs.splice(0, command.split(HEREDOC_WORD).length - 1)
    const words = shellWords(takeRedirections(command)?.command ?? command)
    // Anywhere in the words: another program can start the shell, as in `sudo -u dev bash -c "..."`.
    const runner = words.findIndex(isScriptRunner)
    if (runner === -1) return [words]
    const scripts = [...words.slice(runner + 1).filter((word) => /\s/.test(word)), ...handedOver]
    return [words, ...scripts.flatMap((script) => listRunCommands(script, depth + 1))]
  })
  return [...own, ...innerCommands(read).flatMap((inner) => commandsOf(inner, depth))]
}

/** Whether a word starts a program that runs a script, in any notation of Linux or Windows. */
function isScriptRunner(word: string): boolean {
  return SCRIPT_RUNNERS.has(baseProgramName(word).toLowerCase().replace(/\.exe$/, ""))
}
