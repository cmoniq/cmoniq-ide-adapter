/**
 * Diagnostic check for Claude Code `ToolSearch` on non-Anthropic providers.
 *
 * Claude Code's `ToolSearch` returns Anthropic-proprietary `tool_reference` blocks without plain
 * text. Non-Anthropic Anthropic-compatible endpoints (such as MiniMax or third-party proxies)
 * drop or blank those blocks, causing models to see an empty tool result and retry `ToolSearch`
 * repeatedly unless `ENABLE_TOOL_SEARCH=false` is set alongside `ANTHROPIC_BASE_URL`.
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** Canonical Anthropic API hostname that natively expands `tool_reference` blocks. */
const ANTHROPIC_API_HOST = "api.anthropic.com"

/** Subdomain suffix owned by Anthropic. */
const ANTHROPIC_HOST_SUFFIX = ".anthropic.com"

/** Loopback hostnames that may front a local `squirrelevant` proxy. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])

/** Default `squirrelevant` gateway port when omitted from its config file. */
const DEFAULT_SQUIRRELEVANT_PORT = 8792

/** Canonical Anthropic protocol path used by `squirrelevant` `nextHops`. */
const ANTHROPIC_MESSAGES_PATH = "/v1/messages"

/** Advisory diagnostic emitted when Claude Code targets a non-Anthropic host with ToolSearch on. */
export interface ClaudeToolSearchDiagnostic {
  readonly code: "claude-code-non-anthropic-tool-search"
  readonly baseUrl: string
  readonly enableToolSearch: string | null
  readonly message: string
  readonly remediation: string
}

/** Whether `hostname` belongs to Anthropic's native API hosts. */
function isAnthropicHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase()
  return normalized === ANTHROPIC_API_HOST || normalized.endsWith(ANTHROPIC_HOST_SUFFIX)
}

/** Whether `url` parses to an Anthropic native host. */
function isAnthropicUrl(rawUrl: string): boolean {
  try {
    return isAnthropicHost(new URL(rawUrl).hostname)
  } catch {
    return false
  }
}

/** Resolve the `squirrelevant` config path from environment or XDG default. */
function squirrelevantConfigPath(env: NodeJS.ProcessEnv): string {
  const explicit = env["SQUIRRELEVANT_CONFIG"]?.trim()
  if (explicit) return explicit
  const xdgConfig = env["XDG_CONFIG_HOME"]?.trim()
  const baseConfig = xdgConfig || join(env["HOME"]?.trim() || homedir(), ".config")
  return join(baseConfig, "squirrelevant", "config.json")
}

/**
 * When `parsedUrl` points at a loopback `squirrelevant` gateway on its configured port,
 * resolve the upstream URL for either a named prefix (`/<upstream>`) or bare `/v1/messages`.
 */
function resolveLoopbackSquirrelevantUpstream(
  parsedUrl: URL,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (!LOOPBACK_HOSTS.has(parsedUrl.hostname.toLowerCase())) return undefined
  const configPath = squirrelevantConfigPath(env)
  if (!existsSync(configPath)) return undefined
  let parsedConfig: unknown
  try {
    parsedConfig = JSON.parse(readFileSync(configPath, "utf8"))
  } catch {
    return undefined
  }
  if (!parsedConfig || typeof parsedConfig !== "object" || Array.isArray(parsedConfig)) return undefined
  const cfg = parsedConfig as Record<string, unknown>
  const configuredPort = typeof cfg["port"] === "number" ? cfg["port"] : DEFAULT_SQUIRRELEVANT_PORT
  const urlPort = parsedUrl.port ? Number(parsedUrl.port) : (parsedUrl.protocol === "https:" ? 443 : 80)
  if (urlPort !== configuredPort) return undefined

  const trimmedPath = parsedUrl.pathname.replace(/\/+$/, "")
  if (trimmedPath === "") {
    const nextHops = cfg["nextHops"]
    if (!nextHops || typeof nextHops !== "object" || Array.isArray(nextHops)) return undefined
    const hop = (nextHops as Record<string, unknown>)[ANTHROPIC_MESSAGES_PATH]
    return typeof hop === "string" && hop.trim().length > 0 ? hop.trim() : undefined
  }
  const prefixMatch = /^\/([a-zA-Z0-9_-]+)$/.exec(trimmedPath)
  if (!prefixMatch) return undefined
  const upstreams = cfg["upstreams"]
  if (!upstreams || typeof upstreams !== "object" || Array.isArray(upstreams)) return undefined
  const upstream = (upstreams as Record<string, unknown>)[prefixMatch[1]!]
  return typeof upstream === "string" && upstream.trim().length > 0 ? upstream.trim() : undefined
}

/**
 * Inspect `ANTHROPIC_BASE_URL` and `ENABLE_TOOL_SEARCH` and return an advisory warning when a
 * non-Anthropic provider is configured without `ENABLE_TOOL_SEARCH=false`.
 */
export function checkClaudeToolSearchEnv(
  env: NodeJS.ProcessEnv = process.env,
): ClaudeToolSearchDiagnostic | undefined {
  const rawBaseUrl = env["ANTHROPIC_BASE_URL"]?.trim()
  if (!rawBaseUrl) return undefined

  let parsedUrl: URL | undefined
  try {
    parsedUrl = new URL(rawBaseUrl)
  } catch {
    parsedUrl = undefined
  }
  if (parsedUrl && isAnthropicHost(parsedUrl.hostname)) return undefined

  const resolvedUpstream = parsedUrl ? resolveLoopbackSquirrelevantUpstream(parsedUrl, env) : undefined
  if (resolvedUpstream && isAnthropicUrl(resolvedUpstream)) return undefined

  const rawEnable = env["ENABLE_TOOL_SEARCH"]?.trim()
  if (rawEnable !== undefined && rawEnable.toLowerCase() === "false") return undefined

  const targetSummary = resolvedUpstream ? `${rawBaseUrl} -> ${resolvedUpstream}` : rawBaseUrl
  return {
    code: "claude-code-non-anthropic-tool-search",
    baseUrl: rawBaseUrl,
    enableToolSearch: rawEnable && rawEnable.length > 0 ? rawEnable : null,
    message:
      `ANTHROPIC_BASE_URL (${targetSummary}) targets a non-Anthropic endpoint while ENABLE_TOOL_SEARCH is not "false"; ` +
      "Claude Code ToolSearch returns textless tool_reference blocks that cause retry loops on non-Anthropic providers.",
    remediation:
      "Set ENABLE_TOOL_SEARCH=false alongside ANTHROPIC_BASE_URL in your non-Anthropic Claude Code launcher or provider settings.",
  }
}
