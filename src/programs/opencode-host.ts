import type { McpHost, ProgramPromptInput, ToolHost } from "../host.js"
import { configuredMcpServers } from "../skills/mcp-wiring.js"

/**
 * The part of the context of OpenCode that the host of the tools needs.
 *
 * The context of OpenCode carries more than the host needs: the host asks the IDE for the
 * session, its messages, synthetic program prompts, and the MCP servers.
 */
export interface OpenCodeHostContext {
  readonly session: {
    get?: (input: {
      sessionID: string
    }) => Promise<{ readonly projectID?: string; readonly location?: { readonly directory?: string } } | undefined>
    context?: (input: { sessionID: string }) => Promise<readonly unknown[]>
    synthetic?: (input: { sessionID: string; text: string; metadata?: Record<string, unknown> }) => void | Promise<unknown>
  }
  readonly mcp?: {
    transform(
      callback: (editor: { set(name: string, config: Record<string, unknown>): void }) => void,
    ): Promise<unknown>
    reload(): Promise<unknown>
  }
}

/**
 * The host of the tools for OpenCode.
 *
 * The directory of a session comes from the session itself: the harness moves a session into
 * a worktree after the first prompt, and a tool that guards a write has to judge the write in
 * the checkout the session works in - not in the directory the server was started in.
 *
 * The MCP servers come from the IDE as well: the IDE owns the connection to a server, and a
 * tool that mounts one asks the IDE to carry it.
 */
export function createOpenCodeToolHost(
  ctx: OpenCodeHostContext,
  fallbackDirectory?: string,
  env?: NodeJS.ProcessEnv,
): ToolHost {
  return {
    ide: "opencode",
    async resolveSessionDirectory(sessionId: string): Promise<string | undefined> {
      const get = ctx.session.get
      if (!get) return fallbackDirectory
      try {
        const info = await get({ sessionID: sessionId })
        return info?.location?.directory ?? fallbackDirectory
      } catch {
        // A session that cannot be asked for keeps the directory the server was started in:
        // the tool judges the write there, and it says so in the verdict of the refusal.
        return fallbackDirectory
      }
    },
    mcp: createOpenCodeMcpHost(ctx),
    async listMcpServers(): Promise<readonly string[]> {
      return configuredMcpServers("opencode", env ?? process.env)
    },
    ...(typeof ctx.session.context === "function"
      ? {
          async readSessionMessages(sessionId: string): Promise<readonly unknown[] | undefined> {
            try {
              const messages = await ctx.session.context!({ sessionID: sessionId })
              return Array.isArray(messages) ? messages : undefined
            } catch {
              return undefined
            }
          },
        }
      : {}),
    ...(typeof ctx.session.synthetic === "function"
      ? {
          async sendProgramPrompt(input: ProgramPromptInput): Promise<void> {
            await ctx.session.synthetic!({
              sessionID: input.sessionId,
              text: input.text,
              // Always stamp origin: "program" so translateOpenCodePayload classifies the prompt
              // as a program prompt rather than a user prompt (SRQ-RAT-177).
              metadata: { ...(input.metadata ?? {}), origin: "program" },
            })
          },
        }
      : {}),
  }
}

/** The MCP part of the host of OpenCode - undefined when OpenCode carries no servers. */
function createOpenCodeMcpHost(ctx: OpenCodeHostContext): McpHost | undefined {
  const mcp = ctx.mcp
  if (!mcp) return undefined
  return {
    transform: (callback) => mcp.transform(callback),
    reload: () => mcp.reload(),
  }
}
