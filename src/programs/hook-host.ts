import { normalizeWslPath } from "../adapters/wsl-paths.js"
import { sessionWorktree } from "../changed-paths/session-worktree.js"
import type { AgenticIde } from "../events.js"
import type { McpHost, ToolHost } from "../host.js"
import { configuredMcpServers } from "../skills/mcp-wiring.js"

/** Hook-per-process agentic IDEs served by the subprocess / warm-daemon hook runner. */
export type HookHostIde = Exclude<AgenticIde, "opencode">

/** Configuration for a hook-based IDE `ToolHost` (`claude-code`, `codex`, `antigravity`). */
export interface HookToolHostOptions {
  /** Fallback working directory (typically the hook payload's `cwd` or workspace directory). */
  readonly fallbackDirectory?: string
  /** Environment used to locate IDE MCP configuration files (defaults to `process.env` at call time). */
  readonly env?: NodeJS.ProcessEnv
  /** Optional live MCP host when a caller supplies one; undefined by default for hook-per-process IDEs. */
  readonly mcp?: McpHost
  /** Optional session worktree resolver override; defaults to `sessionWorktree`. */
  readonly resolveWorktree?: (sessionId: string, directory: string) => string | undefined
}

/**
 * Create the `ToolHost` for a hook-per-process agentic IDE (`claude-code`, `codex`, `antigravity`).
 *
 * - `resolveSessionDirectory` resolves the session's dedicated git worktree (`session/<slug>`)
 *   when one exists in the repository of `fallbackDirectory`, and falls back cleanly to the
 *   normalized `fallbackDirectory` otherwise.
 * - `listMcpServers` reads the IDE's own MCP configuration file (`~/.claude.json`,
 *   `$CODEX_HOME/config.toml`, or `~/.gemini/config/mcp_config.json`) without mutating it.
 * - `mcp` stays `undefined` by default because hook-per-process IDEs carry no live runtime
 *   `transform`/`reload` MCP host API (SRQ-AIA-018).
 */
export function createHookToolHost(
  ide: HookHostIde,
  options: HookToolHostOptions = {},
): ToolHost {
  const resolveWorktree = options.resolveWorktree ?? sessionWorktree
  const fallbackDirectory = options.fallbackDirectory
    ? normalizeWslPath(options.fallbackDirectory)
    : undefined

  return {
    ide,
    async resolveSessionDirectory(sessionId: string): Promise<string | undefined> {
      if (!fallbackDirectory) return undefined
      if (!sessionId) return fallbackDirectory
      try {
        const worktree = resolveWorktree(sessionId, fallbackDirectory)
        return worktree || fallbackDirectory
      } catch {
        return fallbackDirectory
      }
    },
    ...(options.mcp === undefined ? {} : { mcp: options.mcp }),
    async listMcpServers(): Promise<readonly string[]> {
      return configuredMcpServers(ide, options.env ?? process.env)
    },
  }
}
