/**
 * Antigravity `hooks.json` subagent policy hook (`block-subagents`).
 *
 * Translates neutral `kind: "subagent"` permission entries from the approved
 * agent-settings lock into the `block-subagents` `PreToolUse` entry of
 * `~/.gemini/config/hooks.json` (and the Windows desktop config directory when
 * present), leaving every other hook entry (such as `impeccable`) untouched.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homeDir } from "@cmoniq/cmoniq-config"

import { detectWindowsAntigravityConfigDir } from "../plugin-slot/antigravity-windows-bridge.js"
import type { PermissionEntry } from "./agent-settings.js"

/** Top-level hook key managed in Antigravity `hooks.json`. */
export const ANTIGRAVITY_SUBAGENT_HOOK_KEY = "block-subagents"

const SUBAGENT_TOOL_MATCHER = "invoke_subagent|define_subagent|browser_subagent|invoke_browser_subagent"
const BROWSER_SUBAGENT_RESOURCE = "browser"
const BROWSER_SUBAGENT_TOOL_NAMES = ["browser_subagent", "invoke_browser_subagent"] as const

const DENY_REASON =
  "Sub-agents are switched off on this machine: do this work yourself in this conversation. " +
  "The rule is the hook block-subagents in ~/.gemini/config/hooks.json."

export interface SubagentPolicy {
  readonly denyAll: boolean
  readonly allowed: readonly string[]
  readonly denied: readonly string[]
}

export interface AntigravityHooksTarget {
  readonly path: string
  readonly windowsDistro?: string
}

export interface AntigravityHooksOptions {
  readonly windowsDistro?: string
}

export interface AntigravityHooksMergeReport {
  readonly action: "written" | "unchanged" | "removed"
}

/** Antigravity `hooks.json` target(s) (Linux + Windows WSL bridge when detected). */
export function antigravityHooksTargets(env: NodeJS.ProcessEnv = process.env): readonly AntigravityHooksTarget[] {
  const home = homeDir(env)
  const targets: AntigravityHooksTarget[] = [{ path: join(home, ".gemini", "config", "hooks.json") }]
  const winConfigDir = detectWindowsAntigravityConfigDir(env)
  if (winConfigDir) {
    const distro = env.WSL_DISTRO_NAME?.trim() || "Ubuntu"
    targets.push({ path: join(winConfigDir, "hooks.json"), windowsDistro: distro })
  }
  return targets
}

/** Antigravity `hooks.json` target file path(s). */
export function antigravityHooksFiles(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  return antigravityHooksTargets(env).map((target) => target.path)
}

/** Extracts the effective subagent deny/allow policy from neutral permission entries. */
export function subagentPolicyOf(entries: readonly PermissionEntry[]): SubagentPolicy {
  const subagentEntries = entries.filter((entry) => entry.kind === "subagent")
  const denyAll = subagentEntries.some((entry) => entry.resource === "*" && entry.effect === "deny")
  const allowed = [
    ...new Set(
      subagentEntries
        .filter((entry) => entry.effect === "allow" && entry.resource !== "*")
        .map((entry) => entry.resource),
    ),
  ].sort()
  const denied = [
    ...new Set(
      subagentEntries
        .filter((entry) => entry.effect === "deny" && entry.resource !== "*")
        .map((entry) => entry.resource),
    ),
  ].sort()
  return { denyAll, allowed, denied }
}

/** Format a Python single-quoted literal safe inside Windows `cmd /c "..."` (no `"` or `%`). */
function pySingleQuoted(value: string): string {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replaceAll('"', "\\x22")
    .replaceAll("%", "\\x25")
  return `'${escaped}'`
}

function buildPosixFilterCommand(allowed: readonly string[], denied: readonly string[], denyAll: boolean): string {
  const allowedJson = JSON.stringify(allowed)
  const deniedJson = JSON.stringify(denied)
  const browserToolsJson = JSON.stringify(BROWSER_SUBAGENT_TOOL_NAMES)
  const reasonJson = JSON.stringify(DENY_REASON)
  const isInvoke = `isinstance(tc, dict) and tc.get("name") == "invoke_subagent" and isinstance(args, dict)`
  const isBrowserTool = `isinstance(tc, dict) and tc.get("name") in ${browserToolsJson}`
  const expr = denyAll
    ? allowed.includes(BROWSER_SUBAGENT_RESOURCE)
      ? `(${isInvoke} and args.get("TypeName") in ${allowedJson}) or (${isBrowserTool})`
      : `${isInvoke} and args.get("TypeName") in ${allowedJson}`
    : denied.includes(BROWSER_SUBAGENT_RESOURCE)
      ? `not ((${isInvoke} and args.get("TypeName") in ${deniedJson}) or (${isBrowserTool}))`
      : `not (${isInvoke} and args.get("TypeName") in ${deniedJson})`
  const script =
    `import json, sys; d = json.load(sys.stdin); ` +
    `tc = d.get("toolCall") if isinstance(d, dict) else None; ` +
    `args = tc.get("args") if isinstance(tc, dict) else None; ` +
    `ok = ${expr}; ` +
    `print(json.dumps({"decision": "allow"} if ok else {"decision": "deny", "reason": ${reasonJson}}))`
  return `python3 -c '${script.replaceAll("'", "'\\''")}'`
}

function buildWindowsFilterCommand(
  distro: string,
  allowed: readonly string[],
  denied: readonly string[],
  denyAll: boolean,
): string {
  const reasonLit = pySingleQuoted(DENY_REASON)
  if (denyAll && allowed.length === 0) {
    const script = `import json; print(json.dumps({'decision': 'deny', 'reason': ${reasonLit}}))`
    return `wsl.exe -d ${distro} -e python3 -c "${script}"`
  }
  const allowedList = `[${allowed.map(pySingleQuoted).join(", ")}]`
  const deniedList = `[${denied.map(pySingleQuoted).join(", ")}]`
  const browserToolsList = `[${BROWSER_SUBAGENT_TOOL_NAMES.map(pySingleQuoted).join(", ")}]`
  const isInvoke = `isinstance(tc, dict) and tc.get('name') == 'invoke_subagent' and isinstance(args, dict)`
  const isBrowserTool = `isinstance(tc, dict) and tc.get('name') in ${browserToolsList}`
  const expr = denyAll
    ? allowed.includes(BROWSER_SUBAGENT_RESOURCE)
      ? `(${isInvoke} and args.get('TypeName') in ${allowedList}) or (${isBrowserTool})`
      : `${isInvoke} and args.get('TypeName') in ${allowedList}`
    : denied.includes(BROWSER_SUBAGENT_RESOURCE)
      ? `not ((${isInvoke} and args.get('TypeName') in ${deniedList}) or (${isBrowserTool}))`
      : `not (${isInvoke} and args.get('TypeName') in ${deniedList})`
  const script =
    `import json, sys; d = json.load(sys.stdin); ` +
    `tc = d.get('toolCall') if isinstance(d, dict) else None; ` +
    `args = tc.get('args') if isinstance(tc, dict) else None; ` +
    `ok = ${expr}; ` +
    `print(json.dumps({'decision': 'allow'} if ok else {'decision': 'deny', 'reason': ${reasonLit}}))`
  return `wsl.exe -d ${distro} -e python3 -c "${script}"`
}

/** Builds the `block-subagents` hook object for `hooks.json`, or `undefined` when no subagent deny rule applies. */
export function antigravitySubagentHook(
  entries: readonly PermissionEntry[],
  options: AntigravityHooksOptions = {},
): Record<string, unknown> | undefined {
  const policy = subagentPolicyOf(entries)
  if (!policy.denyAll && policy.denied.length === 0) {
    return undefined
  }
  const command = options.windowsDistro
    ? buildWindowsFilterCommand(options.windowsDistro, policy.allowed, policy.denied, policy.denyAll)
    : policy.denyAll && policy.allowed.length === 0
      ? `printf '%s' '${JSON.stringify({ decision: "deny", reason: DENY_REASON })}'`
      : buildPosixFilterCommand(policy.allowed, policy.denied, policy.denyAll)

  return {
    PreToolUse: [
      {
        matcher: SUBAGENT_TOOL_MATCHER,
        hooks: [
          {
            type: "command",
            command,
            timeout: 5,
          },
        ],
      },
    ],
  }
}

/** Merges or retires the `block-subagents` entry in an Antigravity `hooks.json` without touching other hooks. */
export function mergeAntigravityHooksFile(
  path: string,
  entries: readonly PermissionEntry[],
  owned: readonly PermissionEntry[],
  options: AntigravityHooksOptions = {},
): AntigravityHooksMergeReport {
  const want = antigravitySubagentHook(entries, options)
  const had = antigravitySubagentHook(owned, options) !== undefined

  if (want === undefined && !had) {
    return { action: "unchanged" }
  }

  const document: Record<string, unknown> = existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)
    : {}
  const existing = document[ANTIGRAVITY_SUBAGENT_HOOK_KEY]

  if (want === undefined) {
    if (existing === undefined) return { action: "unchanged" }
    delete document[ANTIGRAVITY_SUBAGENT_HOOK_KEY]
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, "utf8")
    return { action: "removed" }
  }

  if (JSON.stringify(existing) === JSON.stringify(want)) {
    return { action: "unchanged" }
  }

  document[ANTIGRAVITY_SUBAGENT_HOOK_KEY] = want
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, "utf8")
  return { action: "written" }
}

/** Returns missing/drifted Antigravity hook keys against the approved entries. */
export function antigravityHooksDrift(
  path: string,
  entries: readonly PermissionEntry[],
  options: AntigravityHooksOptions = {},
): string[] {
  const want = antigravitySubagentHook(entries, options)
  if (want === undefined) return []
  if (!existsSync(path)) return [ANTIGRAVITY_SUBAGENT_HOOK_KEY]
  const document = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  return JSON.stringify(document[ANTIGRAVITY_SUBAGENT_HOOK_KEY]) === JSON.stringify(want)
    ? []
    : [ANTIGRAVITY_SUBAGENT_HOOK_KEY]
}
