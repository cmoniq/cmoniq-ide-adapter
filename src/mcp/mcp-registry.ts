/**
 * Declarative MCP server registry model and ownership lock for `ide-adapter mcp`.
 *
 * Each MCP-capable Cmoniq tool declares its neutral `mcpServer` metadata in the Cmoniq tools
 * registry. This module resolves which servers apply to each IDE (honoring global/IDE/tool
 * toggles, `onlyWhenAbsent` mutual-exclusion guards, and per-IDE overrides) and tracks the
 * owned server names in `~/.config/cmoniq/mcp-wiring.lock.json` so user-configured MCP servers
 * are never touched.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import {
  cmoniqToolsPath,
  isCmoniqToolEnabledForIde,
  readCmoniqToolsRegistry,
  writeJsonConfigAtomic,
  xdgConfigHome,
  type CmoniqMcpServer,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "../events.js"

/** One MCP server declared in the Cmoniq tools registry, along with any suppression reason. */
export interface DeclaredMcpServer {
  /** Tool key / MCP server name (for example `"rattorney"`, `"reqcoon"`). */
  readonly name: string
  /** Neutral server declaration from the tool entry. */
  readonly server: CmoniqMcpServer
  /** Enabled tools that suppress wiring this server via `onlyWhenAbsent`. */
  readonly suppressedBy: readonly string[]
}

/** One MCP server resolved for a specific IDE after applying `ideOverrides`. */
export interface ResolvedMcpServer {
  /** MCP server name in the IDE configuration. */
  readonly name: string
  /** Executable invoked over stdio. */
  readonly command: string
  /** Arguments passed to the executable. */
  readonly args: readonly string[]
  /** Optional allowlist of MCP tool names (Codex `enabled_tools`). */
  readonly enabledTools?: readonly string[]
  /** Optional default approval mode for the server's tools (Codex `default_tools_approval_mode`). */
  readonly approvalMode?: string
  /** Optional Claude Code eager-loading toggle (`alwaysLoad`). */
  readonly alwaysLoad?: boolean
}

/** Path to the lockfile listing MCP server names owned by `ide-adapter mcp`. */
export function mcpLockPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(xdgConfigHome(env), "cmoniq", "mcp-wiring.lock.json")
}

/** Read the sorted list of MCP server names owned by `ide-adapter mcp`. */
export function readOwnedMcpServers(env: NodeJS.ProcessEnv = process.env): string[] {
  const path = mcpLockPath(env)
  if (!existsSync(path)) return []
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    throw new Error(`the MCP lockfile ${path} cannot be read: ${String(error)}`)
  }
  if (text.trim() === "") return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`the MCP lockfile ${path} is not valid JSON: ${String(error)}`)
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`the MCP lockfile ${path} is not a JSON object`)
  }
  const servers = (parsed as Record<string, unknown>)["servers"]
  if (servers === undefined) return []
  if (!Array.isArray(servers) || !servers.every((item): item is string => typeof item === "string" && item.trim() !== "")) {
    throw new Error(`the MCP lockfile ${path} holds an invalid "servers" list`)
  }
  return [...new Set(servers)].sort()
}

/** Write the sorted list of MCP server names owned by `ide-adapter mcp` atomically. */
export function writeOwnedMcpServers(
  names: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const path = mcpLockPath(env)
  const sorted = [...new Set(names)].sort()
  return writeJsonConfigAtomic(path, { version: 1, servers: sorted })
}

/** Whether a named tool is registered and enabled globally in the registry. */
function isToolPresentAndEnabled(
  registry: CmoniqToolsRegistry,
  toolName: string,
  ide?: AgenticIde,
  env?: NodeJS.ProcessEnv,
): boolean {
  if (!Object.hasOwn(registry.tools, toolName)) return false
  return isCmoniqToolEnabledForIde(registry, { tool: toolName, ide, env })
}

/** Read all MCP servers declared in the Cmoniq tools registry, sorted by tool name. */
export function declaredMcpServers(
  env: NodeJS.ProcessEnv = process.env,
): DeclaredMcpServer[] {
  const registry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
  const results: DeclaredMcpServer[] = []
  for (const name of Object.keys(registry.tools).sort()) {
    const entry = registry.tools[name]
    if (!entry?.mcpServer) continue
    const suppressedBy = (entry.mcpServer.onlyWhenAbsent ?? []).filter((other) =>
      isToolPresentAndEnabled(registry, other, undefined, env),
    )
    results.push({ name, server: entry.mcpServer, suppressedBy })
  }
  return results
}

/** Resolve one declared MCP server for a specific IDE, applying any `ideOverrides[ide]`. */
export function resolveMcpServerForIde(
  name: string,
  server: CmoniqMcpServer,
  ide: AgenticIde,
): ResolvedMcpServer {
  const override = server.ideOverrides?.[ide]
  return {
    name,
    command: override?.command ?? server.command,
    args: [...(override?.args ?? server.args ?? [])],
    ...(override?.enabledTools ? { enabledTools: [...override.enabledTools] } : {}),
    ...(override?.approvalMode ? { approvalMode: override.approvalMode } : {}),
    ...(override?.alwaysLoad === undefined ? {} : { alwaysLoad: override.alwaysLoad }),
  }
}

/**
 * Compute the active MCP servers desired for one IDE.
 *
 * Honors global/IDE/tool enablement toggles, `onlyWhenAbsent` mutual exclusion, and optional
 * `--tool` filtering.
 */
export function desiredMcpServersForIde(
  ide: AgenticIde,
  env: NodeJS.ProcessEnv = process.env,
  toolFilter?: string,
): ResolvedMcpServer[] {
  const registry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
  const desired: ResolvedMcpServer[] = []
  for (const name of Object.keys(registry.tools).sort()) {
    if (toolFilter !== undefined && name !== toolFilter) continue
    const entry = registry.tools[name]
    if (!entry?.mcpServer) continue
    if (!isCmoniqToolEnabledForIde(registry, { ide, tool: name, env })) continue
    const suppressed = (entry.mcpServer.onlyWhenAbsent ?? []).some((other) =>
      isToolPresentAndEnabled(registry, other, ide, env),
    )
    if (suppressed) continue
    desired.push(resolveMcpServerForIde(name, entry.mcpServer, ide))
  }
  return desired
}
