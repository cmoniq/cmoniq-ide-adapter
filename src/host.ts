import type { AgenticIde } from "./events.js"

/**
 * The MCP servers of the agentic IDE - the part of the host that carries them.
 *
 * The IDE owns the connection to a server: a tool that mounts a server asks the IDE to carry
 * it and names the command and the environment of the server.
 */
export interface McpHost {
  /** Change the servers of the IDE - the editor names the server it holds. */
  transform(callback: (editor: { set(name: string, config: Record<string, unknown>): void }) => void): Promise<unknown>
  /** Load the changed servers into the IDE. */
  reload(): Promise<unknown>
}

/** Input for sending a synthetic prompt from a program into a session. */
export interface ProgramPromptInput {
  readonly sessionId: string
  readonly text: string
  /** Optional tool metadata; the host always stamps `origin: "program"`. */
  readonly metadata?: Record<string, unknown>
}

/**
 * What the agentic IDE tells a tool about the session it runs in.
 *
 * A tool that the registry of the machine loads knows no IDE: the interface hands it the host
 * and the host answers for the IDE - the directory the session works in, the MCP servers the
 * IDE carries, the messages of the session, and synthetic program prompts.
 */
export interface ToolHost {
  /** The agentic IDE that runs the tool. */
  readonly ide: AgenticIde
  /**
   * The directory the session works in.
   *
   * The session moves: the harness moves it into a worktree after the first prompt. Only the
   * IDE knows where the session sits now, so the tool asks it.
   */
  resolveSessionDirectory(sessionId: string): Promise<string | undefined>
  /** The MCP servers of the IDE - undefined when the IDE carries no live MCP host. */
  readonly mcp?: McpHost
  /**
   * Names of the MCP servers currently configured for this agentic IDE (read-only).
   *
   * Sorted alphabetically; empty when the IDE configuration is absent or unreadable.
   */
  listMcpServers?(): Promise<readonly string[]>
  /**
   * The messages of the session, when the IDE exposes them in-process.
   *
   * Undefined for hook-per-process IDEs that carry no in-process session message store.
   */
  readSessionMessages?(sessionId: string): Promise<readonly unknown[] | undefined>
  /**
   * Send a synthetic prompt from a program into the session.
   *
   * The host stamps `origin: "program"` onto the prompt metadata so tools distinguish it from
   * a prompt typed by the developer (SRQ-RAT-177). Undefined when the IDE cannot accept
   * synthetic prompts from a hook.
   */
  sendProgramPrompt?(input: ProgramPromptInput): Promise<void>
}
