/**
 * Diagnostic check for Claude Code `ToolSearch` on non-Anthropic providers.
 *
 * Claude Code's `ToolSearch` returns Anthropic-proprietary `tool_reference` blocks without plain
 * text. Non-Anthropic Anthropic-compatible endpoints (such as MiniMax or third-party proxies)
 * drop or blank those blocks, causing models to see an empty tool result and retry `ToolSearch`
 * repeatedly unless `ENABLE_TOOL_SEARCH=false` is set alongside `ANTHROPIC_BASE_URL`.
 */

/** Canonical Anthropic API hostname that natively expands `tool_reference` blocks. */
const ANTHROPIC_API_HOST = "api.anthropic.com"

/** Subdomain suffix owned by Anthropic. */
const ANTHROPIC_HOST_SUFFIX = ".anthropic.com"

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

/**
 * Inspect `ANTHROPIC_BASE_URL` and `ENABLE_TOOL_SEARCH` and return an advisory warning when a
 * non-Anthropic provider is configured without `ENABLE_TOOL_SEARCH=false`.
 */
export function checkClaudeToolSearchEnv(
  env: NodeJS.ProcessEnv = process.env,
): ClaudeToolSearchDiagnostic | undefined {
  const rawBaseUrl = env["ANTHROPIC_BASE_URL"]?.trim()
  if (!rawBaseUrl) return undefined

  let isNativeAnthropic = false
  try {
    isNativeAnthropic = isAnthropicHost(new URL(rawBaseUrl).hostname)
  } catch {
    isNativeAnthropic = false
  }
  if (isNativeAnthropic) return undefined

  const rawEnable = env["ENABLE_TOOL_SEARCH"]?.trim()
  if (rawEnable !== undefined && rawEnable.toLowerCase() === "false") return undefined

  return {
    code: "claude-code-non-anthropic-tool-search",
    baseUrl: rawBaseUrl,
    enableToolSearch: rawEnable && rawEnable.length > 0 ? rawEnable : null,
    message:
      `ANTHROPIC_BASE_URL (${rawBaseUrl}) targets a non-Anthropic endpoint while ENABLE_TOOL_SEARCH is not "false"; ` +
      "Claude Code ToolSearch returns textless tool_reference blocks that cause retry loops on non-Anthropic providers.",
    remediation:
      "Set ENABLE_TOOL_SEARCH=false alongside ANTHROPIC_BASE_URL in your non-Anthropic Claude Code launcher or provider settings.",
  }
}
