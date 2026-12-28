/**
 * Whether an agentic IDE is wired to an MCP server, and which MCP servers it carries.
 *
 * The tools of a tool reach an IDE through its wiring: OpenCode carries them in its plugin, the
 * other IDEs through an MCP server in their configuration. A skill that names a tool an IDE does
 * not offer sends the agent after a call that cannot be made, so the wiring decides what a skill
 * may name.
 *
 * - Antigravity reads `~/.gemini/config/mcp_config.json`.
 * - Claude Code reads `~/.claude.json` - the user scope; the project scope is out of reach here.
 * - Codex reads `[mcp_servers.<name>]` tables in `$CODEX_HOME/config.toml` or `~/.codex/config.toml`.
 * - OpenCode reads `mcp.servers` in `~/.config/opencode/opencode.json`.
 */
import { readFileSync } from "node:fs"
import type { AgenticIde } from "../events.js"
import { mcpConfigFileForIde } from "../mcp/mcp-writers.js"

/** Matches a top-level `[mcp_servers.<name>]` TOML table header (excluding sub-tables like `.env`). */
const CODEX_MCP_TABLE_RE = /^\s*\[mcp_servers\.(?:"([^"]+)"|([^\].\s]+))\]\s*(?:#.*)?$/gm

/** Return sorted keys of a plain-object server map whose values are non-null plain objects. */
function configuredServerNamesFromRecord(raw: unknown): string[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return []
  const names: string[] = []
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      names.push(name)
    }
  }
  return names.sort()
}

/** Read top-level `[mcp_servers.<name>]` server names from Codex's `config.toml`. */
function codexConfiguredMcpServers(path: string): string[] {
  let config: string
  try {
    config = readFileSync(path, "utf8")
  } catch {
    return []
  }
  const names = new Set<string>()
  for (const match of config.matchAll(CODEX_MCP_TABLE_RE)) {
    const name = match[1] ?? match[2]
    if (name) names.add(name)
  }
  return [...names].sort()
}

/**
 * List the MCP servers currently configured for an agentic IDE (read-only, sorted).
 *
 * A configuration that is missing, unreadable, or not valid JSON returns an empty list and never
 * throws, because a broken IDE config file must not fail a session hook.
 */
export function configuredMcpServers(
  ide: AgenticIde,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const path = mcpConfigFileForIde(ide, env)
  if (ide === "codex") return codexConfiguredMcpServers(path)
  let config: unknown
  try {
    config = JSON.parse(readFileSync(path, "utf8")) as unknown
  } catch {
    return []
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) return []
  const root = config as Record<string, unknown>
  if (ide === "opencode") {
    const mcp = root["mcp"]
    if (typeof mcp !== "object" || mcp === null || Array.isArray(mcp)) return []
    return configuredServerNamesFromRecord((mcp as Record<string, unknown>)["servers"])
  }
  return configuredServerNamesFromRecord(root["mcpServers"])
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
  return configuredMcpServers(ide, env).includes(server)
}
