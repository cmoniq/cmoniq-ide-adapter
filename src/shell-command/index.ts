/**
 * The module that reads a shell command.
 *
 * The module says what the shell reads in a command and whether the command writes. It holds no
 * gate: each tool decides what a write means for its own work.
 */

export {
  HEREDOC_WORD,
  SUBSTITUTION_WORD,
  innerCommands,
  readShellText,
  type HeredocBody,
  type ShellText,
} from "./read-shell-text.js"

export { shellWords, splitShellCommands, splitShellParts, withoutKeywords } from "./split-shell-parts.js"

export { takeRedirections, type TakenRedirections } from "./take-redirections.js"

export {
  commandWrites,
  gitSubCommand,
  sedWrites,
  shellCommandWrites,
  unwrapInvocation,
  type Invocation,
} from "./judge-shell-command.js"
