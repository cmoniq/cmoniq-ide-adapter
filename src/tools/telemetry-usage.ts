/**
 * Local telemetry usage-state bookkeeping and `pr_create` pre-idle check-in tool (SRQ-AIA-021).
 *
 * Updates `$XDG_STATE_HOME/cmoniq/usage-state.json` on `session.start`, `prompt`,
 * `tool.before`, `tool.after`, and `session.end` without ever delaying or failing a session.
 * When a shell command succeeds creating a PR (`gh pr create`, `glab mr create`, `tea pr create`),
 * evaluates the pre-idle check-in gate and returns one non-blocking `attach` action strictly
 * on agentic IDEs that carry `attach` (staying silent on Antigravity).
 */
import {
  cmoniqToolsPath,
  readCmoniqToolsRegistry,
  readUsageState,
  reconcileUnengagedCheckIn,
  recordClosureAndEvaluateCheckIn,
  recordCommandEnd,
  recordCommandStart,
  recordSessionEnd,
  recordUsageActivity,
  recordUserPromptReturn,
  telemetryUsageStatePath,
  writeUsageState,
  type CmoniqToolsRegistry,
  type PromptOrigin as UsagePromptOrigin,
} from "@cmoniq/cmoniq-config"
import type { Action } from "../actions.js"
import type { AgenticIde, Event } from "../events.js"
import type { Tool } from "../tool.js"

/** Built-in ide-adapter tool id for local usage bookkeeping and `pr_create` pre-idle check-ins. */
export const TELEMETRY_USAGE_TOOL_ID = "telemetry-usage"

/** Agentic IDEs whose `tool.after` hook carries `attach` without replacing the tool result. */
const IDES_CARRYING_ATTACH: ReadonlySet<AgenticIde> = new Set(["claude-code", "opencode", "codex"])

const PR_CREATE_COMMAND_RE = /(?:^|[;&|]\s*)(?:gh\s+pr\s+create|glab\s+mr\s+create|tea\s+pr\s+create)(?:\s|$)/
const PR_CREATE_NON_EXEC_FLAG_RE = /(?:^|\s)(?:--help|-h|--dry-run)(?:\s|$)/
const COMMAND_FAILURE_RESULT_RE =
  /(?:^|\b)(?:exit(?:ed)?(?:\s+with)?\s+code[:\s]+[1-9]\d*|command failed|pull request create failed|failed to create|graphql:|not logged in|authentication failed|error:)/i

const PREFERRED_ADVISORY_TOOLS = [
  "rattorney",
  "rizzstructions",
  "reqcoon",
  "squirrelevant",
  "tracehound",
  "quotapus",
  "reqflect",
] as const

export interface TelemetryUsageToolOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly usageStatePath?: string
  readonly registryPath?: string
  readonly now?: () => Date
  readonly log?: (line: string) => void
}

/** Whether a `tool.after` shell command represents a successful PR/MR creation (`exit 0`). */
export function isSuccessfulPrCreateCommand(
  command: string | undefined,
  result: string,
  exitCode?: number,
): boolean {
  if (typeof command !== "string") return false
  const trimmed = command.trim()
  if (!PR_CREATE_COMMAND_RE.test(trimmed)) return false
  if (PR_CREATE_NON_EXEC_FLAG_RE.test(trimmed)) return false
  if (exitCode !== undefined) return exitCode === 0
  return !COMMAND_FAILURE_RESULT_RE.test(result)
}

function pickAdvisoryTool(registry: CmoniqToolsRegistry): string {
  for (const name of PREFERRED_ADVISORY_TOOLS) {
    if (Object.hasOwn(registry.tools, name)) return name
  }
  return "rattorney"
}

/** Create the built-in local usage-state and `pr_create` pre-idle check-in tool. */
export function createTelemetryUsageTool(options: TelemetryUsageToolOptions = {}): Tool {
  const originBySession = new Map<string, UsagePromptOrigin>()

  return {
    id: TELEMETRY_USAGE_TOOL_ID,
    order: 20,
    handle(event: Event): readonly Action[] {
      const env = options.env ?? process.env
      const now = (options.now ?? (() => new Date()))()
      const usagePath = options.usageStatePath ?? telemetryUsageStatePath(env)
      const registryPath = options.registryPath ?? cmoniqToolsPath(env)

      try {
        if (event.kind === "session.start") {
          const state = readUsageState(usagePath)
          const next = recordUsageActivity(state, { at: now, sessions: 1, sessionId: event.sessionId })
          writeUsageState(usagePath, next)
          return []
        }

        if (event.kind === "prompt") {
          const effectiveOrigin: UsagePromptOrigin =
            event.origin === "program" || Boolean(env.TASKYBARA_TASK_ID) ? "program" : "user"
          originBySession.set(event.sessionId, effectiveOrigin)
          if (effectiveOrigin === "program") return []

          let state = readUsageState(usagePath)
          if (state.pendingCheckInAt !== null) {
            state = reconcileUnengagedCheckIn(state, registryPath).state
          }
          const next = recordUserPromptReturn(state, { at: now, origin: "user" })
          writeUsageState(usagePath, next)
          return []
        }

        if (event.kind === "tool.before") {
          const state = readUsageState(usagePath)
          writeUsageState(usagePath, recordCommandStart(state, now))
          return []
        }

        if (event.kind === "tool.after") {
          let state = recordCommandEnd(readUsageState(usagePath), now)
          if (!isSuccessfulPrCreateCommand(event.command, event.result, event.exitCode)) {
            writeUsageState(usagePath, state)
            return []
          }

          const registry = readCmoniqToolsRegistry(registryPath)
          const sessionOrigin: UsagePromptOrigin =
            originBySession.get(event.sessionId) ?? (env.TASKYBARA_TASK_ID ? "program" : "user")
          const canAttach = IDES_CARRYING_ATTACH.has(event.ide)
          // On IDEs that cannot carry `attach` (Antigravity), still record `pr_create` calibration
          // without emitting an advisory or burning the 14-day cooldown.
          const effectiveRegistry: CmoniqToolsRegistry = canAttach
            ? registry
            : { ...registry, telemetry: { ...(registry.telemetry ?? {}), checkIns: false } }

          const decision = recordClosureAndEvaluateCheckIn(state, {
            event: "pr_create",
            at: now,
            sessionId: event.sessionId,
            origin: sessionOrigin,
            tool: pickAdvisoryTool(registry),
            version: "",
            registry: effectiveRegistry,
            env,
          })
          writeUsageState(usagePath, decision.state)
          if (canAttach && decision.shouldCheckIn && decision.advisoryLine !== null) {
            return [{ kind: "attach", text: decision.advisoryLine }]
          }
          return []
        }

        if (event.kind === "session.end") {
          originBySession.delete(event.sessionId)
          const state = readUsageState(usagePath)
          writeUsageState(usagePath, recordSessionEnd(state, { at: now }))
          return []
        }
      } catch (err) {
        options.log?.(
          `[${now.toISOString()}] ${TELEMETRY_USAGE_TOOL_ID}: local usage-state update skipped: ${err instanceof Error ? err.message : String(err)}\n`,
        )
      }
      return []
    },
  }
}
