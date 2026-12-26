/**
 * The permissions of Antigravity: the translation of the model and the merge into its files.
 *
 * Antigravity has two front ends with two files: the CLI reads `~/.gemini/antigravity-cli/settings.json`
 * (`permissions`) and the desktop reads `~/.gemini/config/config.json`
 * (`userSettings.globalPermissionGrants`). Both hold the same rules: `command(git add)` for a
 * command and `mcp(rattorney/read_request)` for a tool of the registry, each in the list of its
 * effect (`allow`, `deny`, `ask`).
 *
 * The merge writes the approved entries and removes the entries that the adapter owned and that
 * the lock no longer holds. Every other entry of the file stays as it is: a grant that a person
 * made by hand is not the adapter's to touch.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homeDir } from "@cmoniq/cmoniq-config"

import { detectWindowsAntigravityConfigDir } from "../plugin-slot/antigravity-windows-bridge.js"
import type { PermissionEffect, PermissionEntry } from "./agent-settings.js"

/** The lists of the effects in a file of Antigravity. */
const EFFECT_LISTS: readonly PermissionEffect[] = ["allow", "deny", "ask"]

/** True when an entry belongs in Antigravity's settings/config permission lists (not hooks.json). */
function isAntigravityGrantEntry(entry: PermissionEntry): boolean {
  return entry.kind === "command" || entry.kind === "mcp"
}

/** The rule of Antigravity for one entry of the model. */
export function antigravityRule(entry: PermissionEntry): string {
  return `${entry.kind}(${entry.resource})`
}

/** The entry of the model for one rule of Antigravity; undefined when the rule is not one. */
export function parseAntigravityRule(rule: string): PermissionEntry | undefined {
  const match = /^(command|mcp)\((.*)\)$/.exec(rule)
  if (!match) return undefined
  return { kind: match[1] as PermissionEntry["kind"], resource: match[2], effect: "allow" }
}

/**
 * The entry of the model for one rule of Antigravity that sits in a list of an effect.
 *
 * The effect of a rule is the effect of the list it sits in: `command(git add)` in the list of
 * the grants that are allowed is the entry with the effect `allow`.
 */
export function parseAntigravityRuleOfEffect(rule: string, effect: PermissionEffect): PermissionEntry | undefined {
  const entry = parseAntigravityRule(rule)
  return entry ? { ...entry, effect } : undefined
}

/**
 * Does a rule of Antigravity cover a grant of the same effect?
 *
 * A rule whose resource ends with a star covers the resources that begin with the part before
 * the star: `command(*)` covers every command, `mcp(rattorney/*)` every tool of the server
 * `rattorney`.
 */
export function antigravityCovers(rule: PermissionEntry, grant: PermissionEntry): boolean {
  if (rule.kind !== grant.kind) return false
  if (rule.effect !== grant.effect) return false
  if (rule.resource === grant.resource) return true
  if (!rule.resource.endsWith("*")) return false
  return grant.resource.startsWith(rule.resource.slice(0, -1))
}

/** The files of the front ends of Antigravity (including Windows desktop config when running under WSL). */
export function antigravityFiles(env: NodeJS.ProcessEnv = process.env): {
  readonly cli: string
  readonly desktop: string
  readonly windowsDesktop?: string
} {
  const home = homeDir(env)
  const winConfigDir = detectWindowsAntigravityConfigDir(env)
  return {
    cli: join(home, ".gemini", "antigravity-cli", "settings.json"),
    desktop: join(home, ".gemini", "config", "config.json"),
    ...(winConfigDir ? { windowsDesktop: join(winConfigDir, "config.json") } : {}),
  }
}

/** Every Antigravity settings target file paired with its front-end schema kind. */
export function antigravityTargetEntries(
  env: NodeJS.ProcessEnv = process.env,
): readonly (readonly ["cli" | "desktop", string])[] {
  const files = antigravityFiles(env)
  return [
    ["cli", files.cli],
    ["desktop", files.desktop],
    ...(files.windowsDesktop ? ([["desktop", files.windowsDesktop]] as const) : []),
  ]
}

/** The path of the list of the permissions inside a file of Antigravity. */
function listPath(file: "cli" | "desktop"): readonly string[] {
  return file === "cli" ? ["permissions"] : ["userSettings", "globalPermissionGrants"]
}

/** What a merge did: the entries it wrote, the entries it left and the entries it removed. */
export interface MergeReport {
  readonly written: readonly string[]
  readonly unchanged: readonly string[]
  readonly removed: readonly string[]
}

/** Read the list of an effect of a file of Antigravity. */
function readList(document: Record<string, unknown>, path: readonly string[]): string[] {
  let current: unknown = document
  for (const key of path) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return []
    current = (current as Record<string, unknown>)[key]
  }
  if (!Array.isArray(current)) return []
  return current.filter((item): item is string => typeof item === "string")
}

/** Write the list of an effect of a file of Antigravity, leaving every other key alone. */
function writeList(document: Record<string, unknown>, path: readonly string[], list: readonly string[]): void {
  let current = document
  for (const key of path.slice(0, -1)) {
    if (typeof current[key] !== "object" || current[key] === null || Array.isArray(current[key])) {
      current[key] = {}
    }
    current = current[key] as Record<string, unknown>
  }
  current[path[path.length - 1]] = [...list]
}

/**
 * Merge the approved entries into one file of Antigravity.
 *
 * The entries the adapter owned before are the ones of the previous lock; they are removed when
 * the lock no longer holds them. Every other entry of the file stays as it is.
 */
export function mergeAntigravityFile(
  path: string,
  file: "cli" | "desktop",
  entries: readonly PermissionEntry[],
  owned: readonly PermissionEntry[],
): MergeReport {
  const grantEntries = entries.filter(isAntigravityGrantEntry)
  const ownedGrantEntries = owned.filter(isAntigravityGrantEntry)
  const document = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {}
  const written: string[] = []
  const unchanged: string[] = []
  const removed: string[] = []
  for (const effect of EFFECT_LISTS) {
    const listPathOfEffect = [...listPath(file), effect]
    const list = readList(document, listPathOfEffect)
    const ownedRules = new Set(ownedGrantEntries.filter((entry) => entry.effect === effect).map(antigravityRule))
    const approvedRules = grantEntries.filter((entry) => entry.effect === effect).map(antigravityRule)
    const kept = list.filter((rule) => !ownedRules.has(rule) || approvedRules.includes(rule))
    const added = approvedRules.filter((rule) => !kept.includes(rule))
    const dropped = list.filter((rule) => ownedRules.has(rule) && !approvedRules.includes(rule))
    written.push(...added)
    unchanged.push(...kept.filter((rule) => approvedRules.includes(rule)))
    removed.push(...dropped)
    writeList(document, listPathOfEffect, [...kept, ...added])
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, "utf8")
  return { written, unchanged, removed }
}

/**
 * The approved entries that a file of Antigravity does not hold yet.
 *
 * The rules of the file are read as they are: a rule of an effect that the lock does not hold
 * is not missing, the file has more than the lock.
 */
export function missingAntigravityEntries(
  path: string,
  file: "cli" | "desktop",
  entries: readonly PermissionEntry[],
): readonly string[] {
  const grantEntries = entries.filter(isAntigravityGrantEntry)
  if (!existsSync(path)) return grantEntries.map(antigravityRule)
  const document = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  const missing: string[] = []
  for (const effect of EFFECT_LISTS) {
    const list = readList(document, [...listPath(file), effect])
    for (const entry of grantEntries.filter((item) => item.effect === effect)) {
      const rule = antigravityRule(entry)
      if (!list.includes(rule)) missing.push(rule)
    }
  }
  return missing
}

/** What an adoption did: the grants it removed and the grants it left. */
export interface AdoptReport {
  readonly removed: readonly string[]
  readonly kept: readonly string[]
}

/**
 * Remove the grants of a file of Antigravity that an approved rule already covers.
 *
 * A grant of a person that an approved rule covers is redundant: the rule carries the grant out
 * as well. The grants that no approved rule covers stay: they are the ones of the person.
 */
export function adoptAntigravityFile(
  path: string,
  file: "cli" | "desktop",
  entries: readonly PermissionEntry[],
): AdoptReport {
  const grantEntries = entries.filter(isAntigravityGrantEntry)
  const document = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {}
  const removed: string[] = []
  const kept: string[] = []
  for (const effect of EFFECT_LISTS) {
    const listPathOfEffect = [...listPath(file), effect]
    const list = readList(document, listPathOfEffect)
    const rules = grantEntries.filter((entry) => entry.effect === effect)
    const keptList = list.filter((rule) => {
      const grant = parseAntigravityRuleOfEffect(rule, effect)
      if (!grant) {
        kept.push(rule)
        return true
      }
      const approved = rules.some((rule) => rule.kind === grant.kind && rule.resource === grant.resource)
      if (approved) {
        kept.push(rule)
        return true
      }
      if (rules.some((rule) => antigravityCovers(rule, grant))) {
        removed.push(rule)
        return false
      }
      kept.push(rule)
      return true
    })
    writeList(document, listPathOfEffect, keptList)
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, "utf8")
  return { removed, kept }
}
