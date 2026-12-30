import { setupSessionWorktree } from "../tools/session-worktree/setup-session-worktree.js"
import { createOpenCodeSessionWorktreePort, type OpenCodeSessionWorktreeContext } from "./opencode-session-worktree.js"
import { createOpenCodeAdapter } from "../adapters/opencode.js"
import type { OpenCodeContext } from "../adapters/opencode-carry.js"
import { OPENCODE_VERSION } from "../adapters/opencode-translate.js"
import { claimEventOnce } from "../event-claim.js"
import { createInterfaceLogger, type Logger } from "../logging.js"
import { resolveIdePid } from "../resolve-ide-pid.js"
import { runHook, type HookRunInput } from "../runner.js"
import { isRuntimeToggleEnabled } from "../runtime-toggles.js"
import type { Tool } from "../tool.js"
import { createOpenCodeEventTranslator, isIgnoredOpenCodeBusEvent } from "./opencode-events.js"
import { createOpenCodeToolHost } from "./opencode-host.js"
import { startOpenCodeServerLogRotation } from "./opencode-server-log.js"

/**
 * The program of the interface for OpenCode.
 *
 * OpenCode calls the hooks of a plugin; every hook is handed to the runner of the interface,
 * which turns the payload into the event of the interface, asks the tools that answer events,
 * and carries the actions of the tools into the answer OpenCode takes: a text into the
 * transcript of the session, a text on the result of a tool call, a refusal of the call.
 *
 * The tools are given by the caller: the plugin of the package wires them, and so does the
 * harness, which runs this program inside OpenCode. No tool is found at runtime (PRQ-AIA-001).
 */

/** The context of OpenCode that the program needs. */
export interface OpenCodeProgramContext {
  readonly session: {
    hook: (name: string, handler: (input: never) => Promise<void>) => void
    context?: (input: { sessionID: string }) => Promise<readonly unknown[]>
    synthetic?: (input: { sessionID: string; text: string; metadata?: Record<string, unknown> }) => void | Promise<unknown>
    compact?: (input: { sessionID: string }) => void | Promise<unknown>
    get?: (input: {
      sessionID: string
    }) => Promise<{ readonly projectID?: string; readonly location?: { readonly directory?: string } } | undefined>
  }
  readonly tool: {
    hook: (name: string, handler: (input: never) => Promise<void>) => void
  }
  readonly permission?: {
    assert?: (input: {
      sessionID: string
      agent: string
      source: { type: "tool"; messageID: string; id: string }
      action: string
      resources?: readonly string[]
      metadata?: Record<string, unknown>
    }) => Promise<unknown>
  }
  readonly event?: {
    subscribe: (input?: {
      types?: readonly string[]
      signal?: AbortSignal
    }) => AsyncIterable<{ type: string; data?: unknown; id?: string }>
  }
  readonly location?: { directory?: string }
  readonly directory?: string
  readonly mcp?: {
    transform(
      callback: (editor: { set(name: string, config: Record<string, unknown>): void }) => void,
    ): Promise<unknown>
    reload(): Promise<unknown>
  }
}

/** The tools that answer the events of OpenCode. */
export interface OpenCodeProgramOptions {
  readonly tools: readonly Tool[]
  /** The logger of the program - the program makes one when it is not given. */
  readonly logger?: Logger
  /** Environment checked for live runtime toggles. */
  readonly env?: NodeJS.ProcessEnv
}

/**
 * The events of the bus of OpenCode that the interface reads.
 *
 * The bus of OpenCode V2 carries the payload of an event under `data`; the events of a session
 * and the hooks that are observed are named here (SRQ-AIA-002, SRQ-AIA-008).
 */
const BUS_EVENTS: readonly string[] = [
  "session.created",
  "session.idle",
  "session.compaction.ended",
  "session.compaction.started",
  "session.compaction.failed",
  "session.model.selected",
  "session.agent.selected",
  "session.retry.scheduled",
  "session.tool.failed",
]

/** The id of the tool that holds the log of the lifecycle events. */
const LIFECYCLE_TOOL_ID = "lifecycle-events-logging"

/**
 * Register the hooks of OpenCode.
 *
 * The program answers every hook of the session: the prompt, the tool call before and after
 * it, the compaction and the events the session publishes.
 *
 * The program gives back the teardown: it ends the subscription to the bus of the server and
 * the rotation of the log of the server.
 */
export async function createOpenCodeProgram(
  ctx: OpenCodeProgramContext,
  options: OpenCodeProgramOptions,
): Promise<() => void> {
  const cwd = ctx.location?.directory ?? ctx.directory
  const logger: Logger = options.logger ?? createInterfaceLogger()
  const env = options.env ?? process.env

  // The adapter of the interface carries a `say` into the transcript of the session only when
  // the OpenCode host exposes `ctx.session.synthetic`; omitting it lets the adapter distinguish
  // a missing synthetic writer (`unconfirmed`) from a resolved write (`synthetic-write`).
  const adapterContext: OpenCodeContext = {
    session: {
      ...(typeof ctx.session.synthetic === "function"
        ? {
            synthetic: async (input) => {
              await ctx.session.synthetic?.({ sessionID: input.sessionID, text: input.text })
            },
          }
        : {}),
      ...(typeof ctx.session.compact === "function"
        ? {
            compact: async (input) => {
              await ctx.session.compact?.({ sessionID: input.sessionID })
            },
          }
        : {}),
    },
    permission: ctx.permission,
  }

  // One adapter for the whole session: the translator of the bus remembers the tool of a call
  // that is running and the arguments it was made with, so the events that follow the start of
  // a call know them.
  const adapter = createOpenCodeAdapter(adapterContext, { cwd })

  // The tools know the IDE through their host: the directory the session works in, the MCP
  // servers the IDE carries. A tool of the registry loads without knowing any IDE.
  const toolHost = createOpenCodeToolHost(ctx, cwd)
  for (const tool of options.tools) tool.attach?.(toolHost)

  /**
   * The tool that holds the log of the lifecycle events.
   *
   * It is not a tool of the interface: it answers with no action and it never sees a hook.
   * It holds the events of the bus - every event of it, translated the way the translator of
   * the interface reads them.
   */
  const lifecycle = options.tools.find((tool) => tool.id === LIFECYCLE_TOOL_ID)
  const host = ctx as OpenCodeProgramContext & Partial<OpenCodeSessionWorktreeContext>
  // The worktree of a session belongs to rattorney: the adapter registers the strategy and
  // removes the worktree of a session whose branch has landed - it creates nothing.
  const worktree =
    host.worktree?.transform && typeof host.session.move === "function" && typeof host.session.get === "function" && host.event?.subscribe
      ? setupSessionWorktree(createOpenCodeSessionWorktreePort(host as OpenCodeSessionWorktreeContext), {
          ide: adapter.ide,
          env,
        })
      : undefined
  const tools = options.tools.filter(tool => tool !== lifecycle)

  /** One hook of OpenCode: the payload becomes the event of the interface. */
  const answerHook = async (
    kind: string,
    payload: unknown,
    commitAnswer?: HookRunInput["commitAnswer"],
  ): Promise<unknown> => {
    const idePid = resolveIdePid(adapter.ide)
    const result = await runHook({
      adapter,
      tools,
      payload: { kind, payload },
      logger,
      env,
      ...(idePid === undefined ? {} : { idePid }),
      ...(commitAnswer === undefined ? {} : { commitAnswer }),
    })
    return result.answer
  }

  ctx.session.hook("prompt", async (input: never) => {
    await answerHook("prompt", input)
  })

  ctx.tool.hook("execute.before", async (input: never) => {
    // A refusal throws here and stops the call.
    await answerHook("tool.before", input)
  })

  ctx.tool.hook("execute.after", async (input: never) => {
    // A text on the result of the call rides on the result the hook changes; commit before
    // `Tool.onHandoff` so tools observe the completed `result-mutation` boundary.
    await answerHook("tool.after", input, ({ answer }) => {
      const next = (answer as { result?: unknown } | undefined)?.result
      if (next === undefined) return
      ;(input as { result?: unknown }).result = next
      return "result-mutation"
    })
  })

  ctx.session.hook("compaction", async (input: never) => {
    await answerHook("compaction", input, ({ answer }) => {
      const instructions = (answer as { system?: readonly string[] } | undefined)?.system ?? []
      if (instructions.length === 0) return
      // The instructions go into the system prompt of the compaction. A result would replace the
      // summary that OpenCode writes with the summary of the tool (SRQ-AIA-002).
      const compaction = input as { system?: Array<{ type: string; text: string }> }
      const system = compaction.system ?? []
      for (const text of instructions) {
        system.push({ type: "text", text })
      }
      compaction.system = system
      return "compaction-system"
    })
  })

  const controller = new AbortController()

  // The events of the session arrive as an endless stream; the interface reads them. The
  // program that holds the log of the lifecycle events reads every event of the bus, the
  // program without it reads the events the tools of the interface answer.
  const stream = ctx.event?.subscribe(
    lifecycle ? { signal: controller.signal } : { types: BUS_EVENTS, signal: controller.signal },
  )
  if (stream) {
    const translator = lifecycle ? createOpenCodeEventTranslator({ cwd }) : undefined
    const warned = new Set<string>()
    ;(async () => {
      for await (const raw of stream) {
        if (isIgnoredOpenCodeBusEvent(raw.type)) continue
        const translation = translator?.translate({ type: raw.type, data: raw.data })
        const lifecycleEnabled =
          translation !== undefined &&
          isRuntimeToggleEnabled({ ide: adapter.ide, tool: LIFECYCLE_TOOL_ID, env, logger })
        if (translation && !translation.ok) {
          // The event is not one the interface knows: it is named once, in the log of the
          // server, and the tools of the interface do not see it.
          if (lifecycleEnabled && claimEventOnce(LIFECYCLE_TOOL_ID, raw)) {
            const key = `${translation.missingField}:${translation.detail ?? ""}`
            if (!warned.has(key)) {
              warned.add(key)
              logger.warn("an event of OpenCode was dropped", {
                ide: adapter.ide,
                version: OPENCODE_VERSION,
                missing_field: translation.missingField,
                detail: translation.detail ?? "",
              })
            }
          }
          continue
        }
        if (translation && lifecycleEnabled && claimEventOnce(LIFECYCLE_TOOL_ID, raw)) {
          // The bus is global and every location loads the plugin: the event is written
          // down once, by the first instance that sees it.
          await lifecycle!.handle(translation.event)
        }
        if (!BUS_EVENTS.includes(raw.type)) continue
        await answerHook(raw.type, raw.data)
      }
    })().catch((cause: unknown) => {
      // Expected abort during plugin teardown stays quiet; unexpected bus failures are logged.
      if (!controller.signal.aborted) {
        logger.warn("OpenCode event stream ended unexpectedly", {
          ide: adapter.ide,
          version: OPENCODE_VERSION,
          error: cause instanceof Error ? cause.message : String(cause),
        })
      }
    })
  }

  // The log of the server grows without a bound; the rotation keeps it readable.
  let stopRotation: () => void = () => {}
  if (lifecycle) {
    stopRotation = startOpenCodeServerLogRotation({
      log: (line) => {
        logger.warn(line)
      },
    })
  }

  return () => {
    controller.abort()
    worktree?.close?.()
    stopRotation()
  }
}
