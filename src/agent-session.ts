/**
 * How a command knows that an agent runs it, in which session, and inside which agentic IDE
 * (SRQ-AIA-012).
 *
 * Every agentic IDE marks the commands it runs in their environment. The marks of the IDEs are
 * read directly: the hand-off of ide-adapter (`RATTORNEY_SESSION_ID`) needs its plugin, and a
 * plugin that is missing must not turn an agent into the owner.
 */
import type { AgenticIde } from "./events.js"
import { AGENTIC_IDES } from "./events.js"
import { SESSION_ID_VARIABLE } from "./programs/claude-code-session-env.js"
import { resolveIdePid } from "./resolve-ide-pid.js"
import { git } from "./tools/session-worktree/git.js"

/** Prefix of a session-owned worktree branch (`session/<session-slug>`). */
const SESSION_BRANCH_PREFIX = "session/"

/** Environment variables that name an explicit IDE override when present. */
export const EXPLICIT_IDE_VARIABLES = ["RATTORNEY_PROGRAM", "CMONIQ_IDE"] as const

/** The variables that name the session, from the most explicit to the one of the IDE. */
export const AGENT_SESSION_VARIABLES = [
  SESSION_ID_VARIABLE,
  "OPENCODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ID",
  "ANTIGRAVITY_CONVERSATION_ID",
  "CODEX_THREAD_ID",
] as const

/** The variables that say "an agent runs this" without naming a session. */
export const AGENT_MARK_VARIABLES = ["CLAUDECODE", "ANTIGRAVITY_AGENT"] as const

/** Source from which a command's session id was resolved. */
export type CommandSessionSource = "explicit" | "env" | "worktree"

/** Structured outcome of resolving the session and agentic IDE of a command (SRQ-AIA-012). */
export type CommandSessionResolution =
  | {
      readonly ok: true
      readonly sessionId: string
      readonly agenticIde?: AgenticIde
      readonly source: CommandSessionSource
    }
  | {
      readonly ok: false
      readonly agenticIde?: AgenticIde
      readonly instruction: string
    }

/** Options for `resolveCommandSession`. */
export interface ResolveCommandSessionOptions {
  /** Environment to inspect (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv
  /** Working directory inspected for `session/<slug>` worktree disambiguation when env has no session id. */
  readonly cwd?: string
  /** Session id passed explicitly on a CLI flag or MCP tool argument. */
  readonly explicitSession?: string
  /** Agentic IDE passed explicitly by the caller. */
  readonly explicitIde?: AgenticIde
  /** Optional command-specific syntax hint included in the unknown-session instruction. */
  readonly commandHint?: string
  /**
   * When true (or when `resolveIdePid` is injected), fall back to process ancestry via
   * `resolveIdePid` if no IDE env var is present. Defaults to false when an explicit `env`
   * object is provided so synthetic unit-test environments never inherit the host IDE.
   */
  readonly probeProcessTree?: boolean
  /** Injectable process-tree lookup for deterministic tests. */
  readonly resolveIdePid?: (ide: AgenticIde) => number | undefined
  /** Injectable git current-branch reader for deterministic tests. */
  readonly readBranch?: (cwd: string) => string | undefined
}

function asAgenticIde(value: string | undefined): AgenticIde | undefined {
  const trimmed = value?.trim().toLowerCase()
  if (!trimmed) return undefined
  return (AGENTIC_IDES as readonly string[]).includes(trimmed) ? (trimmed as AgenticIde) : undefined
}

/**
 * Detect which agentic IDE owns the current command from environment variables (and optionally
 * process ancestry).
 */
export function detectAgenticIde(
  env: NodeJS.ProcessEnv = process.env,
  options: {
    readonly probeProcessTree?: boolean
    readonly resolveIdePid?: (ide: AgenticIde) => number | undefined
  } = {},
): AgenticIde | undefined {
  for (const name of EXPLICIT_IDE_VARIABLES) {
    const explicit = asAgenticIde(env[name])
    if (explicit) return explicit
  }
  if (env.OPENCODE_SESSION_ID?.trim()) return "opencode"
  if (env.CLAUDE_CODE_SESSION_ID?.trim() || env.CLAUDECODE?.trim()) return "claude-code"
  if (env.ANTIGRAVITY_CONVERSATION_ID?.trim() || env.ANTIGRAVITY_AGENT?.trim()) return "antigravity"
  if (env.CODEX_THREAD_ID?.trim()) return "codex"

  const probe = options.resolveIdePid ?? (options.probeProcessTree ? resolveIdePid : undefined)
  if (probe) {
    for (const ide of AGENTIC_IDES) {
      if (probe(ide) !== undefined) return ide
    }
  }
  return undefined
}

/** The session the environment names, or the empty text when it names none. */
export function agentSessionOf(env: NodeJS.ProcessEnv = process.env): string {
  for (const name of AGENT_SESSION_VARIABLES) {
    const session = env[name]?.trim()
    if (session) return session
  }
  return ""
}

/** Whether an agent runs the command, with or without a session it names. */
export function isAgentEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return agentSessionOf(env) !== "" || AGENT_MARK_VARIABLES.some((name) => Boolean(env[name]?.trim()))
}

/** Standard instruction returned when ide-adapter cannot tell which session a command belongs to. */
export function formatUnknownSessionInstruction(commandHint?: string): string {
  const hint = commandHint?.trim()
  if (hint) {
    return `Unable to determine the session id for this command. Name the session explicitly: ${hint}`
  }
  return 'Unable to determine the session id for this command. Name the session explicitly (for example, --session <session-id> or session: "<session-id>").'
}

function readCurrentGitBranch(cwd: string): string | undefined {
  try {
    const branch = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]).trim()
    return branch || undefined
  } catch {
    return undefined
  }
}

function sessionFromWorktreeBranch(
  cwd: string,
  readBranch: (dir: string) => string | undefined,
): string | undefined {
  const branch = readBranch(cwd)?.trim()
  if (!branch || !branch.startsWith(SESSION_BRANCH_PREFIX)) return undefined
  const slug = branch.slice(SESSION_BRANCH_PREFIX.length).trim()
  return slug || undefined
}

/**
 * Resolve the session id and agentic IDE for a shell command or MCP tool call (SRQ-AIA-012).
 *
 * Precedence:
 * 1. Explicit session id passed by caller (`explicitSession`).
 * 2. Environment variables (`RATTORNEY_SESSION_ID`, `OPENCODE_SESSION_ID`,
 *    `CLAUDE_CODE_SESSION_ID`, `ANTIGRAVITY_CONVERSATION_ID`, `CODEX_THREAD_ID`).
 * 3. Session-owned worktree branch (`session/<slug>`) in `cwd` (shared checkouts such as `main`
 *    never guess a session).
 * 4. Refusal outcome with a concrete instruction to name the session explicitly.
 */
export function resolveCommandSession(
  options: ResolveCommandSessionOptions = {},
): CommandSessionResolution {
  const env = options.env ?? process.env
  const probeProcessTree = options.probeProcessTree ?? (options.env === undefined && options.resolveIdePid === undefined)
  const agenticIde =
    options.explicitIde ??
    detectAgenticIde(env, {
      probeProcessTree,
      resolveIdePid: options.resolveIdePid,
    })

  const explicit = options.explicitSession?.trim()
  if (explicit) {
    return { ok: true, sessionId: explicit, ...(agenticIde ? { agenticIde } : {}), source: "explicit" }
  }

  const fromEnv = agentSessionOf(env)
  if (fromEnv) {
    return { ok: true, sessionId: fromEnv, ...(agenticIde ? { agenticIde } : {}), source: "env" }
  }

  if (options.cwd) {
    const fromWorktree = sessionFromWorktreeBranch(options.cwd, options.readBranch ?? readCurrentGitBranch)
    if (fromWorktree) {
      return { ok: true, sessionId: fromWorktree, ...(agenticIde ? { agenticIde } : {}), source: "worktree" }
    }
  }

  return {
    ok: false,
    ...(agenticIde ? { agenticIde } : {}),
    instruction: formatUnknownSessionInstruction(options.commandHint),
  }
}
