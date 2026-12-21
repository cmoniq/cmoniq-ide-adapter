import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { focusStateDir } from "./focus-store.js"

/**
 * The catalog of the abilities that exist on this machine.
 *
 * The catalog is the list of the names a focus may carry: rizzstructions writes it, because it
 * holds the registry of the targets, and every host reads it, because every host refuses a name
 * that does not exist. The file lives in the state directory next to the focuses, for the same
 * reason they live there: the writer and the reader are processes of their own.
 */

/** Named focus profiles: each profile maps a name to the abilities it requires. */
export type FocusProfiles = Readonly<Record<string, readonly string[]>>

/** The full ability catalog of the machine: abilities and named focus profiles. */
export interface AbilityCatalog {
  /** The abilities that exist on this machine, as `<kind>:<id>`. */
  readonly abilities: readonly string[]
  /** Named focus profiles published alongside the abilities. */
  readonly focusProfiles: FocusProfiles
}

/** The file the catalog of the abilities lives in. */
export function abilityCatalogFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(focusStateDir(env), "abilities.json")
}

/**
 * Write the catalog of the abilities and optional named focus profiles.
 *
 * The names are written as they are given: the catalog holds the names, and the module that
 * writes it knows what a name is.
 */
export function writeAbilityCatalog(
  abilities: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  focusProfiles?: FocusProfiles,
): string {
  const file = abilityCatalogFile(env)
  mkdirSync(dirname(file), { recursive: true })
  const payload =
    focusProfiles !== undefined && Object.keys(focusProfiles).length > 0
      ? { abilities, focusProfiles }
      : { abilities }
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
  return file
}

/**
 * Read the full ability catalog of the machine, including named focus profiles when present.
 *
 * `undefined` when the machine has no catalog or when the file holds something else than a list
 * of names: a host that cannot read the catalog refuses every name, and it says so.
 */
export function readAbilityCatalogWithProfiles(
  env: NodeJS.ProcessEnv = process.env,
): AbilityCatalog | undefined {
  let raw: string
  try {
    raw = readFileSync(abilityCatalogFile(env), "utf8")
  } catch {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
  const record = parsed as { abilities?: unknown; focusProfiles?: unknown }
  if (!Array.isArray(record.abilities)) return undefined
  const abilities = record.abilities.filter((ability): ability is string => typeof ability === "string")
  const focusProfiles: Record<string, readonly string[]> = {}
  if (
    typeof record.focusProfiles === "object" &&
    record.focusProfiles !== null &&
    !Array.isArray(record.focusProfiles)
  ) {
    for (const [name, list] of Object.entries(record.focusProfiles as Record<string, unknown>)) {
      if (Array.isArray(list)) {
        focusProfiles[name] = list.filter((ability): ability is string => typeof ability === "string")
      }
    }
  }
  return { abilities, focusProfiles }
}

/**
 * The catalog of the abilities.
 *
 * `undefined` when the machine has no catalog or when the file holds something else than a list
 * of names: a host that cannot read the catalog refuses every name, and it says so.
 */
export function readAbilityCatalog(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] | undefined {
  return readAbilityCatalogWithProfiles(env)?.abilities
}

/**
 * The named focus profiles published in the ability catalog of the machine.
 *
 * `undefined` when the machine has no readable catalog; `{}` when the catalog carries no
 * `focusProfiles` section.
 */
export function readFocusProfiles(
  env: NodeJS.ProcessEnv = process.env,
): FocusProfiles | undefined {
  return readAbilityCatalogWithProfiles(env)?.focusProfiles
}
