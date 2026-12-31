/**
 * The module that reads a shell command.
 *
 * The module says what the shell reads in a command and classifies it into `"read"`, `"write"`,
 * or `"uncertain"`. It holds no gate: each tool decides what each class means for its own work.
 */

export {
  HEREDOC_WORD,
  SUBSTITUTION_WORD,
  innerCommands,
  readShellText,
  type HeredocBody,
  type ShellText,
} from "./read-shell-text.js"

export { TEXT_PROGRAMS, commandsRunBy, executedCommandsOf, type RunCommand } from "./executed-commands.js"

export { shellWords, splitShellCommands, splitShellParts, withoutKeywords } from "./split-shell-parts.js"

export { takeRedirections, type TakenRedirections } from "./take-redirections.js"

export {
  classifyCommand,
  classifySed,
  classifyShellCommand,
  commandWrites,
  gitSubCommand,
  sedWrites,
  shellCommandWrites,
  unwrapInvocation,
  type Invocation,
  type ShellCommandClass,
} from "./judge-shell-command.js"
