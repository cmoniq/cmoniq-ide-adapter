/**
 * The permissions of Codex (CLI and ChatGPT desktop app): translation and merge.
 *
 * Both Codex front ends share `~/.codex/config.toml` and load Starlark rule files from
 * `~/.codex/rules/*.rules`:
 * - Non-wildcard `command` entries become `prefix_rule(pattern = [...], decision = ...)` lines
 *   in `~/.codex/rules/cmoniq.rules` (leaving Codex's own `default.rules` untouched).
 * - A wildcard `command(*)` allow entry sets top-level `approval_policy` (`"on-request"` when
 *   `ask` command rules exist, `"never"` otherwise) and `sandbox_mode = "danger-full-access"` in
 *   `~/.codex/config.toml`, preserving every other top-level key and every `[table]` (such as
 *   `[mcp_servers.*]` and `[plugins.*]`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homeDir } from "@cmoniq/cmoniq-config"

import type { PermissionEffect, PermissionEntry } from "./agent-settings.js"

/** The Codex files managed by the settings writer. */
export function codexFiles(env: NodeJS.ProcessEnv = process.env): { readonly config: string; readonly rules: string } {
  const codexHome = env.CODEX_HOME ?? join(homeDir(env), ".codex")
  return {
    config: join(codexHome, "config.toml"),
    rules: join(codexHome, "rules", "cmoniq.rules"),
  }
}

/** Map a neutral permission effect to a Codex `prefix_rule` decision. */
function codexDecision(effect: PermissionEffect): "allow" | "prompt" | "forbidden" {
  switch (effect) {
    case "allow":
      return "allow"
    case "ask":
      return "prompt"
    case "deny":
      return "forbidden"
  }
}

/**
 * Split a command resource into prefix tokens for Codex `prefix_rule`.
 *
 * Trailing `*` globs are stripped because `prefix_rule` already matches by command prefix:
 * `"git push --force*"` -> `["git", "push", "--force"]`, `"sudo *"` -> `["sudo"]`.
 */
export function codexPatternTokens(resource: string): string[] {
  return resource
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/\*+$/, ""))
    .filter((token) => token !== "")
}

/** Translate one entry of the model into a Codex `prefix_rule(...)` line, or undefined if not applicable. */
export function codexPrefixRule(entry: PermissionEntry): string | undefined {
  if (entry.kind !== "command") return undefined
  if (entry.resource.trim() === "*") return undefined
  const tokens = codexPatternTokens(entry.resource)
  if (tokens.length === 0) return undefined
  const pattern = tokens.map((token) => JSON.stringify(token)).join(", ")
  return `prefix_rule(pattern = [${pattern}], decision = ${JSON.stringify(codexDecision(entry.effect))})`
}

/** Whether the approved entries allow all commands via wildcard `command(*)`. */
function allowsAllCommands(entries: readonly PermissionEntry[]): boolean {
  return entries.some(
    (entry) => entry.kind === "command" && entry.resource.trim() === "*" && entry.effect === "allow",
  )
}

/** Compute the top-level `approval_policy` implied by the approved entries, or undefined if none. */
export function codexApprovalPolicy(entries: readonly PermissionEntry[]): "on-request" | "never" | undefined {
  if (!allowsAllCommands(entries)) return undefined
  const hasAskGuard = entries.some((entry) => entry.kind === "command" && entry.effect === "ask")
  return hasAskGuard ? "on-request" : "never"
}

/** Compute the top-level `sandbox_mode` implied by the approved entries, or undefined if none. */
export function codexSandboxMode(entries: readonly PermissionEntry[]): "danger-full-access" | undefined {
  return allowsAllCommands(entries) ? "danger-full-access" : undefined
}

/** Merge a single top-level TOML string key into `config.toml` without touching other keys or tables. */
export function mergeCodexTopLevelKey(existing: string, key: string, value: string): string {
  const line = `${key} = ${JSON.stringify(value)}`
  const lines = existing === "" ? [] : existing.split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  const firstTable = lines.findIndex((entry) => /^\s*\[/.test(entry))
  const preambleEnd = firstTable === -1 ? lines.length : firstTable
  const keyPattern = new RegExp(`^\\s*${key}\\s*=`)
  for (let index = 0; index < preambleEnd; index += 1) {
    if (keyPattern.test(lines[index])) {
      lines[index] = line
      return `${lines.join("\n")}\n`
    }
  }
  const insertAt = preambleEnd
  const updated = [
    ...lines.slice(0, insertAt),
    line,
    ...(insertAt < lines.length && lines[insertAt] !== "" ? [""] : []),
    ...lines.slice(insertAt),
  ]
  return `${updated.join("\n")}\n`
}

/** What a Codex merge wrote. */
export interface CodexMergeReport {
  readonly rulesCount: number
  readonly approvalPolicy: "on-request" | "never" | undefined
  readonly sandboxMode: "danger-full-access" | undefined
}

/** Write `~/.codex/rules/cmoniq.rules` and merge `approval_policy` and `sandbox_mode` into `~/.codex/config.toml`. */
export function mergeCodexFiles(
  files: { readonly config: string; readonly rules: string },
  entries: readonly PermissionEntry[],
): CodexMergeReport {
  const rules = entries
    .map(codexPrefixRule)
    .filter((rule): rule is string => rule !== undefined)
  mkdirSync(dirname(files.rules), { recursive: true })
  const header = "# Managed by ide-adapter settings approve — do not edit by hand.\n"
  const rulesText = rules.length > 0 ? `${header}${rules.join("\n")}\n` : header
  writeFileSync(files.rules, rulesText, "utf8")

  const approvalPolicy = codexApprovalPolicy(entries)
  const sandboxMode = codexSandboxMode(entries)
  if (approvalPolicy !== undefined || sandboxMode !== undefined) {
    let content = existsSync(files.config) ? readFileSync(files.config, "utf8") : ""
    if (approvalPolicy !== undefined) {
      content = mergeCodexTopLevelKey(content, "approval_policy", approvalPolicy)
    }
    if (sandboxMode !== undefined) {
      content = mergeCodexTopLevelKey(content, "sandbox_mode", sandboxMode)
    }
    mkdirSync(dirname(files.config), { recursive: true })
    writeFileSync(files.config, content, "utf8")
  }
  return { rulesCount: rules.length, approvalPolicy, sandboxMode }
}

/** Approved Codex rules and top-level settings that are missing from Codex's files. */
export function codexDrift(
  files: { readonly config: string; readonly rules: string },
  entries: readonly PermissionEntry[],
): string[] {
  const missing: string[] = []
  const expectedRules = entries
    .map(codexPrefixRule)
    .filter((rule): rule is string => rule !== undefined)
  const existingRules = existsSync(files.rules) ? readFileSync(files.rules, "utf8") : ""
  for (const rule of expectedRules) {
    if (!existingRules.includes(rule)) missing.push(rule)
  }
  const existingConfig = existsSync(files.config) ? readFileSync(files.config, "utf8") : ""
  const expectedPolicy = codexApprovalPolicy(entries)
  if (expectedPolicy !== undefined) {
    const expectedLine = `approval_policy = ${JSON.stringify(expectedPolicy)}`
    if (!existingConfig.includes(expectedLine)) missing.push(expectedLine)
  }
  const expectedSandbox = codexSandboxMode(entries)
  if (expectedSandbox !== undefined) {
    const expectedLine = `sandbox_mode = ${JSON.stringify(expectedSandbox)}`
    if (!existingConfig.includes(expectedLine)) missing.push(expectedLine)
  }
  return missing
}
