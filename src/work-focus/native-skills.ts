import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { cmoniqToolsPath, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { detectAgenticIde } from "../agent-session.js"
import { AGENTIC_IDES, type AgenticIde } from "../events.js"
import { skillAreaDir, skillFilePath } from "../skills/skill-area.js"
import { readAbilityCatalogWithProfiles, type AbilityCatalog } from "./ability-catalog.js"

/** Registry tool name of rattorney in `cmoniq-tools.json`. */
export const RATTORNEY_TOOL_NAME = "rattorney"

/** Registry tool name of rizzstructions in `cmoniq-tools.json`. */
export const RIZZSTRUCTIONS_TOOL_NAME = "rizzstructions"

/** Which tool owns offering `focus_work` to the agent for this machine (SRQ-AIA-014). */
export type FocusWorkOwner = "rattorney" | "rizzstructions" | "none"

/**
 * Whether a named tool is registered and enabled in `cmoniq-tools.json` (fail-open to `false`).
 */
export function isCmoniqToolEnabledInRegistry(
  toolName: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  try {
    const registry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
    if (registry.enabled === false) return false
    if (!Object.hasOwn(registry.tools, toolName)) return false
    return registry.tools[toolName]?.enabled !== false
  } catch {
    return false
  }
}

/**
 * Determine which tool exposes `focus_work` so the agent sees it exactly once (SRQ-AIA-014).
 *
 * - `"rattorney"` while rattorney is registered and enabled in `cmoniq-tools.json`.
 * - `"rizzstructions"` while rattorney is not registered or disabled and rizzstructions is registered and enabled.
 * - `"none"` when neither tool is registered and enabled.
 */
export function focusWorkOwner(env: NodeJS.ProcessEnv = process.env): FocusWorkOwner {
  if (isCmoniqToolEnabledInRegistry(RATTORNEY_TOOL_NAME, env)) return "rattorney"
  if (isCmoniqToolEnabledInRegistry(RIZZSTRUCTIONS_TOOL_NAME, env)) return "rizzstructions"
  return "none"
}

/**
 * Discover native IDE skills (`skill:<id>`) installed in an agentic IDE's skill folder
 * (`SKILL.md` under `skillAreaDir(ide, env)`), sorted deterministically (SRQ-AIA-013).
 */
export function discoverNativeIdeSkills(
  ide: AgenticIde,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const dir = skillAreaDir(ide, env)
  if (!existsSync(dir)) return []
  try {
    const entries = readdirSync(dir, { withFileTypes: true })
    const skills: string[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      if (existsSync(skillFilePath(ide, entry.name, env))) {
        skills.push(`skill:${entry.name}`)
      }
    }
    return skills.sort()
  } catch {
    return []
  }
}

function configuredRegistryIdes(env: NodeJS.ProcessEnv): AgenticIde[] {
  try {
    const registry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
    if (!registry.ides) return []
    return AGENTIC_IDES.filter((ide) => Boolean(registry.ides?.[ide]))
  } catch {
    return []
  }
}

/**
 * Resolve the effective ability catalog for `focus_work` (SRQ-AIA-013):
 *
 * - While `rizzstructions` is registered and enabled in `cmoniq-tools.json`, return the
 *   rizzstructions-published catalog (`abilities.json`).
 * - While `rizzstructions` is not registered or disabled, fall back to native skills of the
 *   session's agentic IDE (or configured IDEs in `cmoniq-tools.json`).
 * - When no `cmoniq-tools.json` exists on disk and no native IDE skills were found, fall back to
 *   `abilities.json` if present (preserving isolated unit tests without a tools registry).
 */
export function resolveAbilityCatalog(
  options: { readonly env?: NodeJS.ProcessEnv; readonly ide?: AgenticIde } = {},
): AbilityCatalog | undefined {
  const env = options.env ?? process.env
  if (isCmoniqToolEnabledInRegistry(RIZZSTRUCTIONS_TOOL_NAME, env)) {
    return readAbilityCatalogWithProfiles(env)
  }

  const registryExists = existsSync(cmoniqToolsPath(env))
  const ide = options.ide ?? detectAgenticIde(env, { probeProcessTree: false })
  if (ide) {
    const nativeSkills = discoverNativeIdeSkills(ide, env)
    if (nativeSkills.length > 0) {
      return { abilities: nativeSkills, focusProfiles: {} }
    }
    if (registryExists) {
      return { abilities: [], focusProfiles: {} }
    }
  }

  if (registryExists) {
    const ides = configuredRegistryIdes(env)
    const collected = new Set<string>()
    for (const candidate of ides) {
      for (const skill of discoverNativeIdeSkills(candidate, env)) collected.add(skill)
    }
    if (collected.size > 0) {
      return { abilities: [...collected].sort(), focusProfiles: {} }
    }
    return undefined
  }

  return readAbilityCatalogWithProfiles(env)
}
