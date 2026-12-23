/**
 * Per-IDE MCP configuration translators, additive mergers, and drift detectors.
 *
 * - Claude Code (`~/.claude.json`): JSON `mcpServers[name]` (`{ type: "stdio", command, args }`)
 * - Antigravity (`~/.gemini/config/mcp_config.json`): JSON `mcpServers[name]` (`{ command, args }`)
 * - Codex (`$CODEX_HOME/config.toml` or `~/.codex/config.toml`): TOML `[mcp_servers.<name>]`
 * - OpenCode (`~/.config/opencode/opencode.json`): read-only drift detection against `mcp.servers`
 *   (never mutated directly because OpenCode config is git-managed).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { writeJsonConfigAtomic } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "../events.js"
import { homeDir } from "../plugin-slot/slot-layout.js"
import { openCodeFile } from "../settings/opencode.js"
import type { ResolvedMcpServer } from "./mcp-registry.js"

/** Outcome of merging or previewing MCP server entries for one IDE file. */
export interface McpMergeReport {
  readonly ide: AgenticIde
  readonly path: string
  readonly written: readonly string[]
  readonly unchanged: readonly string[]
  readonly removed: readonly string[]
  readonly readOnly?: boolean
}

/** Path to Claude Code's user-scope MCP configuration file (`~/.claude.json`). */
export function claudeCodeMcpFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeDir(env), ".claude.json")
}

/** Path to Antigravity's MCP configuration file (`~/.gemini/config/mcp_config.json`). */
export function antigravityMcpFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeDir(env), ".gemini", "config", "mcp_config.json")
}

/** Path to Codex's TOML configuration file (`$CODEX_HOME/config.toml` or `~/.codex/config.toml`). */
export function codexMcpFile(env: NodeJS.ProcessEnv = process.env): string {
  const codexHome = env.CODEX_HOME ?? join(homeDir(env), ".codex")
  return join(codexHome, "config.toml")
}

/** Path to the MCP configuration file for any supported IDE. */
export function mcpConfigFileForIde(ide: AgenticIde, env: NodeJS.ProcessEnv = process.env): string {
  switch (ide) {
    case "claude-code":
      return claudeCodeMcpFile(env)
    case "antigravity":
      return antigravityMcpFile(env)
    case "codex":
      return codexMcpFile(env)
    case "opencode":
      return openCodeFile(env)
  }
}

/** Claude Code entry shape inside `mcpServers`. */
export function claudeCodeMcpEntry(server: ResolvedMcpServer): Record<string, unknown> {
  return {
    type: "stdio",
    command: server.command,
    args: [...server.args],
    ...(server.alwaysLoad === undefined ? {} : { alwaysLoad: server.alwaysLoad }),
  }
}

/** Antigravity entry shape inside `mcpServers`. */
export function antigravityMcpEntry(server: ResolvedMcpServer): Record<string, unknown> {
  return { command: server.command, args: [...server.args] }
}

/** OpenCode V2 entry shape inside `mcp.servers`. */
export function openCodeMcpEntry(server: ResolvedMcpServer): Record<string, unknown> {
  return { type: "local", command: [server.command, ...server.args] }
}

/** Codex key/value fields inside `[mcp_servers.<name>]`. */
export function codexMcpEntry(server: ResolvedMcpServer): Record<string, unknown> {
  return {
    command: server.command,
    args: [...server.args],
    ...(server.enabledTools ? { enabled_tools: [...server.enabledTools] } : {}),
    ...(server.approvalMode ? { default_tools_approval_mode: server.approvalMode } : {}),
  }
}

/** Deep JSON equality for simple plain objects / arrays / primitives. */
function sameJsonValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Read a JSON object file or return `{}` when absent; fail loudly on invalid JSON. */
function readJsonObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {}
  const text = readFileSync(path, "utf8")
  if (text.trim() === "") return {}
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`ERROR: ${path} does not hold a JSON object.`)
  }
  return parsed as Record<string, unknown>
}

/**
 * Merge MCP servers into a JSON `mcpServers` file (Claude Code or Antigravity).
 *
 * Updates only `desired` servers and removes only servers listed in `retireNames`, preserving
 * every other top-level key and every unmanaged MCP server entry.
 */
export function mergeJsonMcpFile(
  ide: "claude-code" | "antigravity",
  path: string,
  desired: readonly ResolvedMcpServer[],
  retireNames: readonly string[],
  options: { readonly dryRun?: boolean } = {},
): McpMergeReport {
  const formatEntry = ide === "claude-code" ? claudeCodeMcpEntry : antigravityMcpEntry
  const document = readJsonObject(path)
  const rawServers = document["mcpServers"]
  const servers: Record<string, unknown> =
    typeof rawServers === "object" && rawServers !== null && !Array.isArray(rawServers)
      ? { ...(rawServers as Record<string, unknown>) }
      : {}

  const desiredByName = new Map(desired.map((entry) => [entry.name, formatEntry(entry)]))
  const written: string[] = []
  const unchanged: string[] = []
  const removed: string[] = []

  for (const name of retireNames) {
    if (!desiredByName.has(name) && Object.hasOwn(servers, name)) {
      delete servers[name]
      removed.push(name)
    }
  }
  for (const [name, expected] of desiredByName.entries()) {
    if (Object.hasOwn(servers, name) && sameJsonValue(servers[name], expected)) {
      unchanged.push(name)
    } else {
      servers[name] = expected
      written.push(name)
    }
  }

  if (!options.dryRun && (written.length > 0 || removed.length > 0)) {
    document["mcpServers"] = servers
    writeJsonConfigAtomic(path, document)
  }
  return { ide, path, written, unchanged, removed }
}

/** Format a scalar or string-array value as TOML. */
function tomlValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "string" || typeof value === "number") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`
  throw new Error(`Unsupported TOML value: ${String(value)}`)
}

const TABLE_HEADER_RE = /^\s*\[\[?([^\]]+)\]\]?\s*$/

/** Extract the `<name>` from a `[mcp_servers.<name>]` TOML table header, or `undefined`. */
function codexServerOfTable(header: string): string | undefined {
  const match = TABLE_HEADER_RE.exec(header)
  if (!match) return undefined
  const tablePath = match[1].trim()
  const prefix = "mcp_servers."
  if (!tablePath.startsWith(prefix)) return undefined
  let name = tablePath.slice(prefix.length).split(".")[0]?.trim() ?? ""
  if (name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1)
  return name || undefined
}

/** Render one `[mcp_servers.<name>]` table block as TOML lines. */
function renderCodexTable(name: string, fields: Record<string, unknown>): string[] {
  const safeName = /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name)
  const lines = [`[mcp_servers.${safeName}]`]
  for (const [key, value] of Object.entries(fields)) {
    lines.push(`${key} = ${tomlValue(value)}`)
  }
  return lines
}

/** Split a TOML document into preamble lines and `(header, body)` table blocks. */
function splitTomlTables(text: string): {
  preamble: string[]
  tables: Array<{ header: string; body: string[] }>
} {
  const preamble: string[] = []
  const tables: Array<{ header: string; body: string[] }> = []
  const rawLines = text === "" ? [] : text.split(/\r?\n/)
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop()
  for (const line of rawLines) {
    if (TABLE_HEADER_RE.test(line)) {
      tables.push({ header: line, body: [] })
    } else if (tables.length > 0) {
      tables[tables.length - 1].body.push(line)
    } else {
      preamble.push(line)
    }
  }
  return { preamble, tables }
}

/** Normalize non-empty key/value lines of a Codex table body for equality checks. */
function nonBlankLines(lines: readonly string[]): string[] {
  return lines.map((line) => line.trim()).filter((line) => line.length > 0)
}

/**
 * Merge MCP servers into Codex's `config.toml` while preserving all preamble keys and
 * unmanaged tables (`[plugins.*]`, hand-written `[mcp_servers.*]`, etc.).
 */
export function mergeCodexMcpFile(
  path: string,
  desired: readonly ResolvedMcpServer[],
  retireNames: readonly string[],
  options: { readonly dryRun?: boolean } = {},
): McpMergeReport {
  const existing = existsSync(path) ? readFileSync(path, "utf8") : ""
  const { preamble, tables } = splitTomlTables(existing)
  const desiredByName = new Map(desired.map((entry) => [entry.name, codexMcpEntry(entry)]))
  const managed = new Set([...desiredByName.keys(), ...retireNames])

  const written: string[] = []
  const unchanged: string[] = []
  const removed: string[] = []
  const seen = new Set<string>()
  const out: string[] = [...preamble]

  for (let index = 0; index < tables.length; index += 1) {
    const { header, body } = tables[index]
    const serverName = codexServerOfTable(header)
    if (serverName === undefined || !managed.has(serverName)) {
      out.push(header, ...body)
      continue
    }
    seen.add(serverName)
    const fields = desiredByName.get(serverName)
    if (!fields) {
      removed.push(serverName)
      continue
    }
    const rendered = renderCodexTable(serverName, fields)
    if (
      header.trim() === rendered[0] &&
      sameJsonValue(nonBlankLines(body), rendered.slice(1))
    ) {
      unchanged.push(serverName)
      out.push(header, ...body)
    } else {
      written.push(serverName)
      out.push(...rendered)
      if (index + 1 < tables.length) out.push("")
    }
  }

  for (const [name, fields] of desiredByName.entries()) {
    if (seen.has(name)) continue
    written.push(name)
    if (out.length > 0 && out[out.length - 1] !== "") out.push("")
    out.push(...renderCodexTable(name, fields))
  }

  if (!options.dryRun && (written.length > 0 || removed.length > 0)) {
    mkdirSync(dirname(path), { recursive: true })
    const serialized = out.length > 0 ? `${out.join("\n").replace(/\n+$/, "")}\n` : ""
    writeFileSync(path, serialized, "utf8")
  }
  return { ide: "codex", path, written, unchanged, removed }
}

/** Check which desired MCP servers are missing or drifted in a JSON IDE config file. */
export function jsonMcpDrift(
  ide: "claude-code" | "antigravity",
  path: string,
  desired: readonly ResolvedMcpServer[],
): string[] {
  const formatEntry = ide === "claude-code" ? claudeCodeMcpEntry : antigravityMcpEntry
  const document = existsSync(path) ? readJsonObject(path) : {}
  const rawServers = document["mcpServers"]
  const servers =
    typeof rawServers === "object" && rawServers !== null && !Array.isArray(rawServers)
      ? (rawServers as Record<string, unknown>)
      : {}
  return desired
    .filter((entry) => !Object.hasOwn(servers, entry.name) || !sameJsonValue(servers[entry.name], formatEntry(entry)))
    .map((entry) => entry.name)
}

/** Check which desired MCP servers are missing or drifted in Codex `config.toml`. */
export function codexMcpDrift(path: string, desired: readonly ResolvedMcpServer[]): string[] {
  if (!existsSync(path)) return desired.map((entry) => entry.name)
  const { tables } = splitTomlTables(readFileSync(path, "utf8"))
  const byName = new Map<string, { header: string; body: string[] }>()
  for (const table of tables) {
    const serverName = codexServerOfTable(table.header)
    if (serverName !== undefined) byName.set(serverName, table)
  }
  const drifted: string[] = []
  for (const entry of desired) {
    const existing = byName.get(entry.name)
    const rendered = renderCodexTable(entry.name, codexMcpEntry(entry))
    if (
      !existing ||
      existing.header.trim() !== rendered[0] ||
      !sameJsonValue(nonBlankLines(existing.body), rendered.slice(1))
    ) {
      drifted.push(entry.name)
    }
  }
  return drifted
}

/** Check which desired MCP servers are missing or drifted in git-managed OpenCode `opencode.json`. */
export function openCodeMcpDrift(path: string, desired: readonly ResolvedMcpServer[]): string[] {
  if (!existsSync(path)) return desired.map((entry) => entry.name)
  const document = readJsonObject(path)
  const mcp = document["mcp"]
  const rawServers =
    typeof mcp === "object" && mcp !== null && !Array.isArray(mcp)
      ? (mcp as Record<string, unknown>)["servers"]
      : undefined
  const servers =
    typeof rawServers === "object" && rawServers !== null && !Array.isArray(rawServers)
      ? (rawServers as Record<string, unknown>)
      : {}
  return desired
    .filter((entry) => !Object.hasOwn(servers, entry.name) || !sameJsonValue(servers[entry.name], openCodeMcpEntry(entry)))
    .map((entry) => entry.name)
}

/** Check MCP drift for any supported IDE without writing to disk. */
export function mcpDriftForIde(
  ide: AgenticIde,
  env: NodeJS.ProcessEnv,
  desired: readonly ResolvedMcpServer[],
): { readonly path: string; readonly drifted: readonly string[] } {
  const path = mcpConfigFileForIde(ide, env)
  switch (ide) {
    case "claude-code":
    case "antigravity":
      return { path, drifted: jsonMcpDrift(ide, path, desired) }
    case "codex":
      return { path, drifted: codexMcpDrift(path, desired) }
    case "opencode":
      return { path, drifted: openCodeMcpDrift(path, desired) }
  }
}
