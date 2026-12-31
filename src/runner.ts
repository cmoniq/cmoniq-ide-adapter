import { currentContext, withContext } from "@cmoniq/cmoniq-logging"
import type { Adapter } from "./adapter.js"
import {
  diffWorktreeOfToolCall,
  rememberWorktreeState,
} from "./changed-paths/changed-paths-tracker.js"
import { dispatchEvent } from "./dispatcher.js"
import type { Event } from "./events.js"
import {
  formatHookStdout,
  safeErrorLogFields,
  type HandoffBoundary,
  type HookAnswerCommit,
  type ToolHandoffOutcome,
} from "./handoff.js"
import type { ToolHost } from "./host.js"
import { createInterfaceLogger, type Logger } from "./logging.js"
import { isRuntimeToggleEnabled } from "./runtime-toggles.js"
import type { Tool } from "./tool.js"

/** What the runner needs for one hook call of an agentic IDE. */
export interface HookRunInput {
  /** The adapter of the agentic IDE the hook belongs to. */
  readonly adapter: Adapter
  /** The tools that answer the events. */
  readonly tools: readonly Tool[]
  /** The payload the agentic IDE sends. */
  readonly payload: unknown
  /** The PID of the IDE process that owns this session and its MCP servers, when known. */
  readonly idePid?: number
  /** Optional host attached to every tool before dispatching this hook call (SRQ-AIA-018). */
  readonly host?: ToolHost
  /** The logger of the run - the runner makes one when it is not given. */
  readonly logger?: Logger
  /** Environment checked for runtime toggles (`CMONIQ_DISABLED`, `CMONIQ_TOOLS_FILE`). */
  readonly env?: NodeJS.ProcessEnv
  /**
   * Optional host commit step executed at the last observable host boundary before notifying
   * participating tools via `Tool.onHandoff`.
   */
  readonly commitAnswer?: (commit: HookAnswerCommit) => HandoffBoundary | void | Promise<HandoffBoundary | void>
}

/** What the runner answers to the agentic IDE. */
export interface HookRunResult {
  /** The text the agentic IDE reads on stdout. */
  readonly stdout: string
  /** The event the payload carried - undefined when the payload has an unknown shape. */
  readonly event?: Event
  /** The answer of the agentic IDE - the plugin of an agentic IDE applies it to its payload. */
  readonly answer?: unknown
  /** Per-tool handoff outcomes at the last observable host boundary, in tool dispatch order. */
  readonly outcomes: readonly ToolHandoffOutcome[]
}

/**
 * Answer one hook call of an agentic IDE.
 *
 * A payload of an unknown shape drops the event: the line names the agentic IDE, its version
 * and the field the payload did not carry (SRQ-AIA-004).
 *
 * The run happens in a logging context that scopes `cmon_session` to the session of the
 * agentic IDE: the repeated hook calls of one IDE session append to one session archive, and
 * the sessions of two IDEs never share one (SRQ-CLG-015).
 */
export async function runHook(input: HookRunInput): Promise<HookRunResult> {
  const env = input.env ?? process.env
  if (!isRuntimeToggleEnabled({ ide: input.adapter.ide, env, logger: input.logger })) {
    return { stdout: "", outcomes: [] }
  }
  const translation = input.adapter.translate(input.payload)
  // A context of the caller wins: a program that runs the hook of an IDE session in a context
  // of its own knows the session better than the payload of the hook does.
  const sessionKey =
    currentContext().cmon_session ??
    (translation.ok && translation.event?.sessionId
      ? `${translation.event.ide}:${translation.event.sessionId}`
      : undefined)

  const execute = async (): Promise<HookRunResult> => {
    const logger = input.logger ?? createInterfaceLogger()
    // The field is named "kind", not "event": cmon-logging reads a field named "event" as the
    // name of the step, and the kind of an event is not a name of that form.
    const call = logger.outcomeLine("hook", ["ide", "version", "kind", "actions", "replaced", "uncarried"])

    if (!translation.ok) {
      logger.warn("the payload of the agentic IDE has a shape the adapter does not know", {
        ide: input.adapter.ide,
        version: input.adapter.version,
        missing_field: translation.missingField,
        ...describePayloadShape(input.payload),
        ...(translation.detail === undefined ? {} : { detail: translation.detail }),
      })
      call.set({
        ide: input.adapter.ide,
        version: input.adapter.version,
        kind: "unknown",
        actions: 0,
        replaced: 0,
        uncarried: 0,
      })
      call.end("dropped")
      return { stdout: "", outcomes: [] }
    }

    const heldTexts = takeHeldTexts(input, env, logger)
    const event = translation.event
    if (!event) {
      // The payload is of a shape the adapter knows, but it carries no event: only the texts of
      // earlier tool calls may wait for it.
      const answer = heldTexts.length > 0 ? input.adapter.heldTexts?.answer(heldTexts) : undefined
      call.set({
        ide: input.adapter.ide,
        version: input.adapter.version,
        kind: "none",
        actions: heldTexts.length,
        replaced: 0,
        uncarried: 0,
      })
      call.end(heldTexts.length > 0 ? "answered" : "no_event")
      return { stdout: formatHookStdout(answer), ...(answer === undefined ? {} : { answer }), outcomes: [] }
    }
    if (event.kind === "prompt" && event.origin === "unknown") {
      // No mark explains the prompt: the line names the program that still sends prompts without
      // the mark of a program, or the IDE whose mark went missing (SRQ-AIA-016).
      logger.warn("the marks of a prompt name no origin", {
        ide: event.ide,
        session_id: event.sessionId,
        marks: event.marks.length > 0 ? event.marks.join(",") : "none",
      })
    }
    const eventWithPaths = withChangedPaths(event, env)
    const enrichedEvent =
      input.idePid !== undefined && eventWithPaths.idePid === undefined
        ? { ...eventWithPaths, idePid: input.idePid }
        : eventWithPaths
    if (input.host !== undefined) {
      for (const tool of input.tools) tool.attach?.(input.host)
    }
    const result = await dispatchEvent(
      enrichedEvent,
      input.tools,
      input.adapter,
      { event: enrichedEvent, payload: input.payload, env },
      logger,
      env,
      { heldTexts, ...(input.commitAnswer === undefined ? {} : { commitAnswer: input.commitAnswer }) },
    )
    call.set({
      ide: input.adapter.ide,
      version: input.adapter.version,
      kind: enrichedEvent.kind,
      actions: result.carried,
      replaced: result.replaced,
      uncarried: result.uncarried.length - result.replaced,
    })
    call.end("answered")
    return {
      stdout: formatHookStdout(result.answer),
      event: enrichedEvent,
      answer: result.answer,
      outcomes: result.outcomes,
    }
  }

  return sessionKey ? await withContext({ cmon_session: sessionKey }, execute) : await execute()
}

/** The texts of earlier tool calls: a store that cannot be read never stops the hook. */
function takeHeldTexts(input: HookRunInput, env: NodeJS.ProcessEnv, logger: Logger): readonly string[] {
  try {
    return input.adapter.heldTexts?.take(input.payload, env) ?? []
  } catch (error) {
    logger.warn("the texts of earlier tool calls are lost", {
      ide: input.adapter.ide,
      ...safeErrorLogFields(error),
    })
    return []
  }
}

/**
 * Hand the tools the paths the tool call created, changed or deleted in the worktree of the
 * session.
 *
 * The snapshot before the call and the snapshot after the call are compared, and the
 * difference is the work of the call. A session without a worktree of its own gets no changed
 * path: git says what changed in a checkout, never who changed it.
 */
function withChangedPaths(event: Event, env: NodeJS.ProcessEnv): Event {
  if (event.kind === "tool.before") {
    rememberWorktreeState(event.sessionId, event.cwd, env)
    return event
  }
  if (event.kind !== "tool.after") return event
  const changedPaths = diffWorktreeOfToolCall(event.sessionId, event.cwd, env)
  if (changedPaths === undefined) return event
  return { ...event, changedPaths }
}

/** Key names only (never values) so dropped hook shapes can be diagnosed from traces. */
function describePayloadShape(payload: unknown): { payload_kind?: string; present_keys: string } {
  if (payload === null) return { present_keys: "null" }
  if (Array.isArray(payload)) return { present_keys: "array" }
  if (typeof payload !== "object") return { present_keys: typeof payload }

  const record = payload as Record<string, unknown>
  if (typeof record.kind === "string" && isPlainObject(record.payload)) {
    return {
      payload_kind: record.kind,
      present_keys: Object.keys(record.payload).sort().join(","),
    }
  }
  const payloadKind =
    typeof record.hook_event_name === "string"
      ? record.hook_event_name
      : typeof record.event === "string"
        ? record.event
        : undefined
  return {
    ...(payloadKind === undefined ? {} : { payload_kind: payloadKind }),
    present_keys: Object.keys(record).sort().join(","),
  }
}

/** Whether the value is a plain object - the shape a payload carries its fields in. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
