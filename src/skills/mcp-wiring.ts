/**
 * Whether an agentic IDE is wired to an MCP server.
 *
 * The tools of a tool reach an IDE through its wiring: OpenCode carries them in its plugin, the
 * other IDEs through an MCP server in their configuration. A skill that names a tool an IDE does
 * not offer sends the agent after a call that cannot be made, so the wiring decides what a skill
 * may name.
 *
 * - Antigravity reads `~/.gemini/config/mcp_config.json`.
 * - Claude Code reads `~/.claude.json` - the user scope; the project scope is out of reach here.
 * - Codex reads `[mcp_servers.<name>]` tables in `~/.codex/config.toml`.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { AgenticIde } from "../events.js"
import { homeDir } from "../plugin-slot/slot-layout.js"

/** The file the MCP servers of an IDE are named in. */
function mcpConfigPath(ide: "antigravity" | "claude-code", env: NodeJS.ProcessEnv): string {
  if (ide === "antigravity") return join(homeDir(env), ".gemini", "config", "mcp_config.json")
  return join(homeDir(env), ".claude.json")
}

/**
 * Whether `~/.codex/config.toml` holds the table of the MCP server.
 *
 * The header of the table is enough to answer, so the file is searched for it instead of being
 * parsed: a TOML parser would be a dependency for one question. A missing file wires nothing.
 */
function codexServerWired(server: string, env: NodeJS.ProcessEnv): boolean {
  let config: string
  const codexHome = env.CODEX_HOME ?? join(homeDir(env), ".codex")
  try {
    config = readFileSync(join(codexHome, "config.toml"), "utf8")
  } catch {
    return false
  }
  const name = server.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`^\\s*\\[mcp_servers\\.(?:${name}|"${name}")\\]\\s*(?:#.*)?$`, "m").test(config)
}

/** The entry of one MCP server, when the configuration names one. */
function serverEntry(config: unknown, server: string): unknown {
  if (typeof config !== "object" || config === null || Array.isArray(config)) return undefined
  const servers = (config as Record<string, unknown>)["mcpServers"]
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) return undefined
  return (servers as Record<string, unknown>)[server]
}

/**
 * Whether the IDE is wired to the MCP server.
 *
 * A configuration that is missing, unreadable or not valid JSON wires nothing: the answer is
 * false and the reading never throws, because a broken file of an IDE is no reason to fail the
 * work that asks what the IDE offers.
 */
export function mcpServerWired(ide: AgenticIde, server: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (ide === "opencode") return true
  if (ide === "codex") return codexServerWired(server, env)
  let config: unknown
  try {
    config = JSON.parse(readFileSync(mcpConfigPath(ide, env), "utf8")) as unknown
  } catch {
    return false
  }
  const entry = serverEntry(config, server)
  return typeof entry === "object" && entry !== null && !Array.isArray(entry)
}
