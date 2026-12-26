/**
 * The permissions of Claude Code: the translation of the model and the merge into its settings file.
 *
 * Claude Code reads `~/.claude/settings.json` (`permissions.{allow,deny,ask}`), strict JSON.
 * A command entry translates to `Bash(<resource>)` and an MCP entry translates to
 * `mcp__<server>__<tool>` (or `mcp__<server>` when no tool is named).
 *
 * The merge writes the approved entries and removes the entries that the adapter owned and that
 * the lock no longer holds. Every other key and manual grant of the file stays as it is.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homeDir } from "@cmoniq/cmoniq-config"

import type { PermissionEffect, PermissionEntry } from "./agent-settings.js"
import type { MergeReport } from "./antigravity.js"

/** The lists of the effects in a settings file of Claude Code. */
const EFFECT_LISTS: readonly PermissionEffect[] = ["allow", "deny", "ask"]

/** The rule of Claude Code for one entry of the model. */
export function claudeCodeRule(entry: PermissionEntry): string {
  if (entry.kind === "command") {
    return `Bash(${entry.resource})`
  }
  const parts = entry.resource.split("/").filter((part) => part !== "")
  return `mcp__${parts.join("__")}`
}

/** The settings file of Claude Code. */
export function claudeCodeFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeDir(env), ".claude", "settings.json")
}

/** Read one effect list from the permissions object of Claude Code. */
function readEffectList(document: Record<string, unknown>, effect: PermissionEffect): string[] {
  const permissions = document["permissions"]
  if (typeof permissions !== "object" || permissions === null || Array.isArray(permissions)) return []
  const list = (permissions as Record<string, unknown>)[effect]
  if (!Array.isArray(list)) return []
  return list.filter((item): item is string => typeof item === "string")
}

/** Write one effect list into the permissions object of Claude Code, leaving every other key alone. */
function writeEffectList(document: Record<string, unknown>, effect: PermissionEffect, list: readonly string[]): void {
  const existing = document["permissions"]
  const permissions =
    typeof existing === "object" && existing !== null && !Array.isArray(existing)
      ? (existing as Record<string, unknown>)
      : {}
  permissions[effect] = [...list]
  document["permissions"] = permissions
}

/**
 * Merge the approved entries into `~/.claude/settings.json`.
 *
 * The entries the adapter owned before are the ones of the previous lock; they are removed when
 * the lock no longer holds them. Every other key and manual grant of the file stays as it is.
 */
export function mergeClaudeCodeFile(
  path: string,
  entries: readonly PermissionEntry[],
  owned: readonly PermissionEntry[],
): MergeReport {
  const document = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {}
  const written: string[] = []
  const unchanged: string[] = []
  const removed: string[] = []
  for (const effect of EFFECT_LISTS) {
    const list = readEffectList(document, effect)
    const ownedRules = new Set(owned.filter((entry) => entry.effect === effect).map(claudeCodeRule))
    const approvedRules = entries.filter((entry) => entry.effect === effect).map(claudeCodeRule)
    const kept = list.filter((rule) => !ownedRules.has(rule) || approvedRules.includes(rule))
    const added = approvedRules.filter((rule) => !kept.includes(rule))
    const dropped = list.filter((rule) => ownedRules.has(rule) && !approvedRules.includes(rule))
    written.push(...added)
    unchanged.push(...kept.filter((rule) => approvedRules.includes(rule)))
    removed.push(...dropped)
    writeEffectList(document, effect, [...kept, ...added])
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, "utf8")
  return { written, unchanged, removed }
}

/** Approved rules that are missing from `~/.claude/settings.json`. */
export function claudeCodeDrift(path: string, entries: readonly PermissionEntry[]): string[] {
  if (!existsSync(path)) {
    return entries.map((entry) => `${entry.effect} ${claudeCodeRule(entry)}`)
  }
  const document = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  const missing: string[] = []
  for (const entry of entries) {
    const rule = claudeCodeRule(entry)
    if (!readEffectList(document, entry.effect).includes(rule)) {
      missing.push(`${entry.effect} ${rule}`)
    }
  }
  return missing
}
