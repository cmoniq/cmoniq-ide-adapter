/**
 * The events of the interface — one shape, whatever the agentic IDE.
 *
 * An adapter translates the payload of its IDE into one of these events; a tool never sees
 * the payload. The fields are the same for every IDE (SRQ-AIA-001).
 */

/**
 * The agentic IDEs the interface serves: the one list of the ecosystem. Every package that
 * names the IDEs reads this list, so a new IDE is added here and in its own code, nowhere else.
 */
export const AGENTIC_IDES = ["opencode", "claude-code", "antigravity", "codex"] as const

/** An agentic IDE the interface serves. */
export type AgenticIde = (typeof AGENTIC_IDES)[number]

/** The fields every event carries, whatever the agentic IDE. */
export interface EventBase {
  /** The agentic IDE the event comes from. */
  readonly ide: AgenticIde
  /** The id of the session the event belongs to. */
  readonly sessionId: string
  /** The turn the event belongs to - the id of the prompt that opened it, when the IDE names it. */
  readonly promptId?: string
  /** The PID of the IDE process that owns this session and its MCP servers, when known. */
  readonly idePid?: number
}

/** The session of the agent started. */
export interface SessionStartEvent extends EventBase {
  readonly kind: "session.start"
  /** The directory the session works in. */
  readonly cwd: string
  /** How the session started: `startup`, `resume`, `clear`, ... - when the IDE names it. */
  readonly source?: string
  /** The parent or root session id when this session is a child subagent session; absent otherwise. */
  readonly parentSessionId?: string
}

/**
 * The origin of a prompt: `user` - the developer typed the prompt; `program` - a program sent
 * the prompt; `unknown` - the marks of the prompt name neither `user` nor `program`, or both.
 */
export type PromptOrigin = "user" | "program" | "unknown"

/** The program that sent a prompt, as far as the mark of the program names it. */
export interface PromptSender {
  /** The name of the sending program. */
  readonly name: string
  /** The session id of the sending program. */
  readonly sessionId?: string
  /** The trace id of the sending program. */
  readonly traceId?: string
}

/** The agentic IDE and the name of the field in its payload a value of a prompt was taken from. */
export interface FieldSource {
  readonly ide: AgenticIde
  /** The name of the field in the payload, dotted for a nested field (`prompt.text`). */
  readonly field: string
}

/**
 * A prompt reached the session - typed by the developer or sent by a program.
 *
 * The fields that several agentic IDEs carry under different names have one name here; every
 * other value of the payload keeps the name the IDE gives it, in `ideDetails` (SRQ-AIA-016).
 */
export interface PromptEvent extends EventBase {
  readonly kind: "prompt"
  /** The text of the prompt. */
  readonly prompt: string
  /** Who the marks of the prompt name as its author. */
  readonly origin: PromptOrigin
  /** The marks found in the payload, named - `hook:UserPromptSubmit`, `metadata.origin:user`, ... */
  readonly marks: readonly string[]
  /** The directory the session works in, when the IDE names it. */
  readonly cwd?: string
  /** The model the prompt goes to, when the IDE names it. */
  readonly model?: string
  /** The permission mode of the session, when the IDE names it. */
  readonly permissionMode?: string
  /** The path of the transcript of the session, when the IDE names it. */
  readonly transcriptPath?: string
  /** The files attached to the prompt, as the IDE describes them. */
  readonly files?: readonly unknown[]
  /** The program that sent the prompt, when its mark names it. */
  readonly sender?: PromptSender
  /** The parent or root session id when this session is a child subagent session; absent otherwise. */
  readonly parentSessionId?: string
  /** The metadata of the prompt: a program marks its own prompts with it (OpenCode). */
  readonly metadata?: Record<string, unknown>
  /** Every other value of the payload, under the name the agentic IDE gives it. */
  readonly ideDetails: Readonly<Record<string, unknown>>
  /** The source of each field: `prompt`, `cwd`, ... and `ideDetails.<name>`. */
  readonly sources: Readonly<Record<string, FieldSource>>
}

/** The agent is about to call a tool. */
export interface ToolBeforeEvent extends EventBase {
  readonly kind: "tool.before"
  /** The name of the tool. */
  readonly tool: string
  /** The path the tool touches, when it touches one. */
  readonly path?: string
  /** The command the tool runs, when it runs one. */
  readonly command?: string
  /**
   * The arguments of the call, as the IDE names them.
   *
   * A tool that judges a call needs the whole call, not the two fields the event names:
   * the text a write would land, the arguments of a tool of the issue tracker.
   */
  readonly input?: Record<string, unknown>
  /** The directory the session works in. */
  readonly cwd?: string
  /**
   * The command the developer ran in the prompt of the IDE and that opened this turn, when the
   * IDE hands it over by no hook of its own. Every tool call of the turn can carry it: its
   * `promptId` tells a tool whether it knows the command already (SRQ-AIA-016).
   */
  readonly shellCommandPrompt?: PromptEvent
}

/** The agent called a tool and got a result. */
export interface ToolAfterEvent extends EventBase {
  readonly kind: "tool.after"
  /** The name of the tool. */
  readonly tool: string
  /** The path the tool touched, when it touched one. */
  readonly path?: string
  /** The command the tool ran, when it ran one. */
  readonly command?: string
  /**
   * The arguments of the call, as the IDE names them - they travel with the event before
   * the call and with the event after it (SRQ-AIA-001).
   */
  readonly input?: Record<string, unknown>
  /** The text of the result of the tool call. */
  readonly result: string
  /** Optional process exit code when the agentic IDE payload supplies one. */
  readonly exitCode?: number
  /** The directory the session works in, when the IDE names it. */
  readonly cwd?: string
  /**
   * The paths of the files the tool call created, changed or deleted in the worktree of the
   * session.
   */
  readonly changedPaths?: readonly string[]
}

/** The agentic IDE is about to compact the context. */
export interface CompactionBeforeEvent extends EventBase {
  readonly kind: "compaction.before"
}

/** The agentic IDE compacted the context. */
export interface CompactionAfterEvent extends EventBase {
  readonly kind: "compaction.after"
}

/** The session of the agent ended. */
export interface SessionEndEvent extends EventBase {
  readonly kind: "session.end"
  /** How the session ended. */
  readonly reason: string
  /** The parent or root session id when this session is a child subagent session; absent otherwise. */
  readonly parentSessionId?: string
}

/**
 * The agentic IDE reported something the interface only writes down.
 *
 * An observational hook is wired for passive inspection: it never reaches the tools that
 * act on a session (SRQ-AIA-008). The metrics carry the numbers of the hook - never the
 * text it brings, which would put the content of a session into the log.
 */
export interface ObservationEvent extends EventBase {
  readonly kind: "observation"
  /** The hook of the agentic IDE that fired. */
  readonly hook: string
  /** The numbers of the hook - the metrics a reader of the log needs. */
  readonly metrics: Readonly<Record<string, string | number>>
}

/** Every event of the interface. */
export type Event =
  | SessionStartEvent
  | PromptEvent
  | ToolBeforeEvent
  | ToolAfterEvent
  | CompactionBeforeEvent
  | CompactionAfterEvent
  | SessionEndEvent
  | ObservationEvent

/**
 * The event of an observational hook.
 *
 * The factory keeps the shape of the event in one place, so every agentic IDE writes the
 * same line into the log of the lifecycle.
 */
export function observationEvent(
  ide: AgenticIde,
  sessionId: string,
  hook: string,
  metrics: Readonly<Record<string, string | number>> = {},
): ObservationEvent {
  return { kind: "observation", ide, sessionId, hook, metrics }
}

/** The kinds of the events. */
export type EventKind = Event["kind"]
