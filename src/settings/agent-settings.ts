/**
 * The permissions of the agent: the model, the lock of the approved entries and the plan.
 *
 * The model is the shape every IDE is translated into: what the agent may do, with which tool
 * and with which effect. Antigravity names the same thing as a rule string
 * (`command(git add)`, `mcp(rattorney/read_request)`), Claude Code names it as `Bash(git add)`
 * and `mcp__rattorney__read_request`, OpenCode names it as an object of action, resource and
 * effect.
 *
 * The lock holds the entries that are approved. The proposals come from two sources: the tools
 * that ask for permissions in their registry entry, and the user's personal permissions file. `approve`
 * writes the lock, the writer of the IDE merges the lock into the file of the IDE.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { cmoniqToolsPath, readCmoniqToolsRegistry, xdgConfigHome } from "@cmoniq/cmoniq-config"

/** What the agent may do with a tool. */
export type PermissionKind = "command" | "mcp" | "subagent"

/** What the agent may do with a tool: always, never, or only after a question. */
export type PermissionEffect = "allow" | "deny" | "ask"

/** One permission of the agent: a tool, what it may do with it, and with which effect. */
export interface PermissionEntry {
  readonly kind: PermissionKind
  readonly resource: string
  readonly effect: PermissionEffect
}

/** The entries that are approved. */
export interface ApprovedSettings {
  readonly entries?: readonly PermissionEntry[]
}

/** User-authored personal permissions loaded from `~/.config/cmoniq/agent-settings.json`. */
export interface PersonalSettings {
  readonly entries?: readonly PermissionEntry[]
}

/** The file of the approved entries: the lock of the adapter. */
export function approvedSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(xdgConfigHome(env), "cmoniq", "agent-settings.lock.json")
}

/** Path to the user-authored personal permissions file. */
export function personalSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(xdgConfigHome(env), "cmoniq", "agent-settings.json")
}

/** The file of the registry of the tools: `$CMONIQ_TOOLS_FILE`, else the file under the config root. */
export function toolRegistryPath(env: NodeJS.ProcessEnv = process.env): string {
  return cmoniqToolsPath(env)
}

/** Read a JSON file; a file that is not there is an empty object, a file that does not parse is an error. */
function readJsonFile(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {}
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    throw new Error(`the file ${path} cannot be read: ${String(error)}`)
  }
  if (text.trim() === "") return {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("it is not an object")
    }
    return parsed as Record<string, unknown>
  } catch (error) {
    throw new Error(`the file ${path} does not hold JSON: ${String(error)}`)
  }
}

/** The entries of a list of permissions, with the entries that do not have their shape named. */
export function entriesOf(value: unknown, source: string): PermissionEntry[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`the permissions of ${source} are not a list`)
  return value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`the permission ${index} of ${source} is not an object`)
    }
    const { kind, resource, effect } = entry as Record<string, unknown>
    if (kind !== "command" && kind !== "mcp" && kind !== "subagent") {
      throw new Error(
        `the permission ${index} of ${source} has the kind ${String(kind)}, which is not one of command, mcp, subagent`,
      )
    }
    if (typeof resource !== "string" || resource === "") {
      throw new Error(`the permission ${index} of ${source} has no resource`)
    }
    if (effect !== "allow" && effect !== "deny" && effect !== "ask") {
      throw new Error(`the permission ${index} of ${source} has the effect ${String(effect)}, which is not one of allow, deny, ask`)
    }
    return { kind, resource, effect }
  })
}

/**
 * The permissions of the tools of the machine: every tool that asks for them, by name.
 *
 * The registry is read through cmoniq-config, which refuses a registry it does not understand.
 * The permissions are then read again as the kinds this adapter can write into an IDE: a kind
 * of the shared vocabulary that the adapter cannot write (`readPath`) is a refusal, not a
 * permission that is dropped without a word.
 */
export function toolProposals(env: NodeJS.ProcessEnv = process.env): { readonly tool: string; readonly entry: PermissionEntry }[] {
  const registry = readCmoniqToolsRegistry(toolRegistryPath(env))
  const proposals: { tool: string; entry: PermissionEntry }[] = []
  for (const [tool, entry] of Object.entries(registry.tools)) {
    for (const permission of entriesOf(entry.agentPermissions, `the tool ${tool}`)) {
      proposals.push({ tool, entry: permission })
    }
  }
  return proposals
}

/** Read user-authored personal permission proposals. */
export function personalProposals(env: NodeJS.ProcessEnv = process.env): PermissionEntry[] {
  const personal = readJsonFile(personalSettingsPath(env)) as PersonalSettings
  return entriesOf(personal.entries, "the personal settings")
}

/** The approved entries: the lock of the adapter. */
export function approvedEntries(env: NodeJS.ProcessEnv = process.env): PermissionEntry[] {
  const approved = readJsonFile(approvedSettingsPath(env)) as ApprovedSettings
  return entriesOf(approved.entries, "the approved settings")
}

/** Write the approved entries: the lock of the adapter. */
export function writeApprovedEntries(entries: readonly PermissionEntry[], env: NodeJS.ProcessEnv = process.env): string {
  const path = approvedSettingsPath(env)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ entries }, null, 2)}\n`, "utf8")
  return path
}

/** The proposals of the plan: the tools and the personal file, without the duplicates. */
export function planProposals(env: NodeJS.ProcessEnv = process.env): PermissionEntry[] {
  const seen = new Set<string>()
  const proposals: PermissionEntry[] = []
  for (const proposal of [...toolProposals(env).map((p) => p.entry), ...personalProposals(env)]) {
    const key = `${proposal.kind}:${proposal.resource}:${proposal.effect}`
    if (seen.has(key)) continue
    seen.add(key)
    proposals.push(proposal)
  }
  return proposals
}

/** The entries of the plan that the lock does not hold yet. */
export function newProposals(env: NodeJS.ProcessEnv = process.env): PermissionEntry[] {
  const approved = new Set(approvedEntries(env).map(keyOf))
  return planProposals(env).filter((proposal) => !approved.has(keyOf(proposal)))
}

/** The entries of the lock that the plan does not hold any more: they are retired. */
export function retiredEntries(env: NodeJS.ProcessEnv = process.env): PermissionEntry[] {
  const proposed = new Set(planProposals(env).map(keyOf))
  return approvedEntries(env).filter((entry) => !proposed.has(keyOf(entry)))
}

/** The key of an entry: the kind, the resource and the effect. */
export function keyOf(entry: PermissionEntry): string {
  return `${entry.kind}:${entry.resource}:${entry.effect}`
}
