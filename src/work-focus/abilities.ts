/**
 * The abilities a focus can name.
 *
 * An ability is one thing the work of a session needs: a craft domain with all its rizzes, one
 * rizz (a skill or a reminder), the develop scope of a project handbook or the use scope of a
 * project handbook. The id of an ability names its kind, so that a reader knows what it holds
 * without knowing the registry: `domain:general-development`, `target:my-app`, `use:my-app`,
 * `reminder:simplicity-first`, `skill:implement-features`.
 */

/** The kinds of ability a focus can name. */
export const ABILITY_KINDS = ["domain", "target", "use", "skill", "reminder"] as const

/** One kind of ability. */
export type AbilityKind = (typeof ABILITY_KINDS)[number]

/** One ability: its kind and the id of the thing it names. */
export interface Ability {
  readonly kind: AbilityKind
  readonly id: string
}

/**
 * The ability of a text: `<kind>:<id>`.
 *
 * `undefined` when the text does not name an ability - the caller decides what to do with a text
 * it cannot read, the module never guesses a kind.
 */
export function parseAbility(text: string): Ability | undefined {
  const separator = text.indexOf(":")
  if (separator <= 0) return undefined
  const kind = text.slice(0, separator)
  const id = text.slice(separator + 1).trim()
  if (!id) return undefined
  if (!(ABILITY_KINDS as readonly string[]).includes(kind)) return undefined
  return { kind: kind as AbilityKind, id }
}

/** The text of an ability: `<kind>:<id>`. */
export function formatAbility(ability: Ability): string {
  return `${ability.kind}:${ability.id}`
}

/**
 * The named abilities that the catalog does not hold.
 *
 * The catalog is the list of the abilities that exist on this machine; a name that is not in it
 * is a name the agent made up, and the caller refuses it.
 */
export function unknownAbilities(named: readonly string[], valid: readonly string[]): string[] {
  const known = new Set(valid)
  return named.filter((name) => !known.has(name))
}
