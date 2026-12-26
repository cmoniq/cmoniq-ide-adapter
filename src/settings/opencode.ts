/**
 * The permissions of OpenCode V2: the translation of the model and the drift check.
 *
 * OpenCode's configuration (`~/.config/opencode/opencode.json`) is symlinked into the repository
 * and reviewed through git, so `ide-adapter` never mutates it directly. It translates command
 * entries into OpenCode V2 `shell` permission rules (`{ action: "shell", resource, effect }`)
 * and reports drift in `settings status`.
 *
 * OpenCode V2 has no `mcp` permission action (MCP servers are configured under `mcp.servers`),
 * so `mcp` entries have no OpenCode V2 permission translation.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { xdgConfigHome } from "@cmoniq/cmoniq-config"

import type { PermissionEffect, PermissionEntry } from "./agent-settings.js"

/** One permission rule in OpenCode V2 `opencode.json`. */
export interface OpenCodePermission {
  readonly action: string
  readonly resource: string
  readonly effect: PermissionEffect
}

/** Translate one entry of the model into an OpenCode V2 permission, or undefined if not applicable. */
export function openCodePermission(entry: PermissionEntry): OpenCodePermission | undefined {
  if (entry.kind === "command") {
    return { action: "shell", resource: entry.resource, effect: entry.effect }
  }
  if (entry.kind === "subagent" && entry.resource === "*") {
    return { action: "subagent", resource: "*", effect: entry.effect }
  }
  return undefined
}

/** The configuration file of OpenCode V2. */
export function openCodeFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(xdgConfigHome(env), "opencode", "opencode.json")
}

/** Read the permissions array of `opencode.json`. */
function readPermissions(path: string): OpenCodePermission[] {
  if (!existsSync(path)) return []
  const document = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  const list = document["permissions"]
  if (!Array.isArray(list)) return []
  const out: OpenCodePermission[] = []
  for (const item of list) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const { action, resource, effect } = item as Record<string, unknown>
    if (
      typeof action === "string" &&
      typeof resource === "string" &&
      (effect === "allow" || effect === "deny" || effect === "ask")
    ) {
      out.push({ action, resource, effect })
    }
  }
  return out
}

/** Approved OpenCode V2 permissions that are missing from `opencode.json`. */
export function openCodeDrift(path: string, entries: readonly PermissionEntry[]): OpenCodePermission[] {
  const existing = readPermissions(path)
  const expected = entries
    .map(openCodePermission)
    .filter((rule): rule is OpenCodePermission => rule !== undefined)
  return expected.filter(
    (want) => !existing.some((have) => have.action === want.action && have.resource === want.resource && have.effect === want.effect),
  )
}
