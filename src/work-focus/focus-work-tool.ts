import type { AgenticIde } from "../events.js"
import {
  type AbilityCatalog,
  type FocusProfiles,
} from "./ability-catalog.js"
import { unknownAbilities } from "./abilities.js"
import { readFocus, writeFocus, type WorkFocus } from "./focus-store.js"
import { resolveAbilityCatalog } from "./native-skills.js"

/** The name of the tool that names what the work of a session needs. */
export const FOCUS_WORK_TOOL_NAME = "focus_work"

/** What the agent reads before it calls the tool. */
export const FOCUS_WORK_DESCRIPTION = [
  "Name the abilities the work of this session needs.",
  "Pass a named `profile` from the ability catalog, explicit `abilities` as `<kind>:<id>`",
  "(`domain:<id>`, `target:<id>`, `use:<id>`, `reminder:<id>`, `skill:<id>`), both combined,",
  "or `none: true` for trivial edits needing no optional craft domain or skill.",
  "Call it before the first edit of an unfocused request or when the work moves on;",
  "the session is handed only what the focus names.",
].join(" ")

/** The arguments the tool takes. */
export const FOCUS_WORK_ARGUMENT_SCHEMA = {
  type: "object",
  properties: {
    profile: {
      type: "string",
      description: "Optional named focus profile from the ability catalog (combinable with abilities).",
    },
    abilities: {
      type: "array",
      items: { type: "string" },
      description: "Optional abilities the work of the session needs, each as `<kind>:<id>`.",
    },
    none: {
      type: "boolean",
      description: "Set true for trivial edits needing no optional craft domain or skill (records an empty ability list).",
    },
    requests: {
      type: "array",
      items: { type: "string" },
      description: "Optional ids of the requests the work serves now. Ids alone name the current request and keep the abilities.",
    },
  },
  required: [] as readonly string[],
} as const

/** What the tool needs to do its work. */
export interface FocusWorkOptions {
  /** The session the focus belongs to. */
  readonly session: string
  /**
   * The abilities that exist on this machine.
   *
   * A caller that does not name them gets the catalog of the machine: the list is one fact, and
   * it lives in the file that rizzstructions writes.
   */
  readonly validAbilities?: readonly string[]
  /** Optional named focus profiles override paired with `validAbilities`. */
  readonly focusProfiles?: FocusProfiles
  /** Agentic IDE of the session (used for native skill fallback when rizzstructions is inactive). */
  readonly ide?: AgenticIde
  /** The environment the state directory is taken from. */
  readonly env?: NodeJS.ProcessEnv
  /** The recorded focus of the session: a call that names only requests keeps its abilities. */
  readonly recorded?: WorkFocus
  /** Active project handbook abilities (`target:<id>`) loaded in the session before focus was set. */
  readonly activeTargets?: readonly string[]
  /** The clock, so that a test can hold the time still. */
  readonly now?: () => number
}

/** Validated and resolved focus arguments ready to persist or check against a task lock. */
export type FocusInputResolution =
  | {
      readonly ok: true
      readonly abilities: readonly string[]
      readonly requests: readonly string[]
      readonly isNone: boolean
    }
  | { readonly ok: false; readonly text: string }

/** What the tool answers. */
export interface FocusWorkOutcome {
  /** Whether the focus was set. */
  readonly ok: boolean
  /** The text the agent reads. */
  readonly text: string
  /** The focus that was set, when it was set. */
  readonly focus?: WorkFocus
}

/** Maximum fallback abilities shown when a catalog holds neither profiles nor domains. */
const FALLBACK_MENU_LIMIT = 12

/** Compact menu listing available project handbooks, focus profiles, and craft domains from an ability catalog. */
export function formatFocusMenu(catalog: AbilityCatalog): string {
  const projects = catalog.abilities.filter((ability) => ability.startsWith("target:")).sort()
  const profiles = Object.keys(catalog.focusProfiles).sort()
  const domains = catalog.abilities.filter((ability) => ability.startsWith("domain:")).sort()
  const parts: string[] = []
  if (projects.length > 0) parts.push(`Project handbooks: ${projects.join(", ")}.`)
  if (profiles.length > 0) parts.push(`Focus profiles: ${profiles.join(", ")}.`)
  if (domains.length > 0) parts.push(`Craft domains: ${domains.join(", ")}.`)
  if (profiles.length === 0 && domains.length === 0) {
    const others = catalog.abilities
      .filter((ability) => !ability.startsWith("target:") && !ability.startsWith("use:"))
      .sort()
    if (others.length > 0) {
      parts.push(`Abilities: ${others.slice(0, FALLBACK_MENU_LIMIT).join(", ")}.`)
    }
  }
  parts.push("(Or pass none: true for trivial edits.)")
  return parts.join(" ")
}

/** What the agent reads before it calls the tool when the catalog defines no focus profiles. */
const FOCUS_WORK_DESCRIPTION_NO_PROFILES = [
  "Name the abilities the work of this session needs.",
  "Pass explicit `abilities` as `<kind>:<id>`",
  "(`domain:<id>`, `target:<id>`, `use:<id>`, `reminder:<id>`, `skill:<id>`),",
  "or `none: true` for trivial edits needing no optional craft domain or skill.",
  "Call it before the first edit of an unfocused request or when the work moves on;",
  "the session is handed only what the focus names.",
].join(" ")

/** Dynamic `focus_work` tool description including available project handbooks, focus profiles, domains, or native skills. */
export function focusWorkDescription(
  env: NodeJS.ProcessEnv = process.env,
  ide?: AgenticIde,
): string {
  const catalog = resolveAbilityCatalog({ env, ide })
  if (!catalog) return FOCUS_WORK_DESCRIPTION
  const hasProfiles = Object.keys(catalog.focusProfiles).length > 0
  const hasMenu = hasProfiles || catalog.abilities.length > 0
  if (!hasMenu) return FOCUS_WORK_DESCRIPTION
  const base = hasProfiles ? FOCUS_WORK_DESCRIPTION : FOCUS_WORK_DESCRIPTION_NO_PROFILES
  return `${base} Available — ${formatFocusMenu(catalog)}`
}

/** Validate and resolve `profile`, `abilities`, `none`, and `requests` without persisting. */
export function resolveFocusInput(
  args: unknown,
  options: Pick<FocusWorkOptions, "validAbilities" | "focusProfiles" | "ide" | "env" | "recorded" | "activeTargets"> = {},
): FocusInputResolution {
  const record =
    typeof args === "object" && args !== null && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {}

  if (record.none !== undefined && typeof record.none !== "boolean") {
    return { ok: false, text: "Invalid `none` argument: expected boolean true or false." }
  }
  if (record.profile !== undefined && typeof record.profile !== "string") {
    return { ok: false, text: "Invalid `profile` argument: expected a focus profile name string." }
  }
  if (record.abilities !== undefined && !Array.isArray(record.abilities)) {
    return { ok: false, text: "Invalid `abilities` argument: expected an array of `<kind>:<id>` strings." }
  }

  const isNone = record.none === true
  const profile = typeof record.profile === "string" && record.profile.trim() !== "" ? record.profile.trim() : undefined
  const named = readStringList(record, "abilities") ?? []
  const requests = readStringList(record, "requests") ?? []

  if (isNone && (profile !== undefined || named.length > 0)) {
    return {
      ok: false,
      text: "Do not combine `none: true` with `profile` or `abilities`: pass either `none: true` alone or the needed profile/abilities.",
    }
  }
  if (!isNone && profile === undefined && named.length === 0) {
    if (requests.length > 0 && options.recorded) {
      const { abilities } = options.recorded
      return { ok: true, abilities, requests, isNone: abilities.length === 0 }
    }
    return {
      ok: false,
      text: "The tool needs `profile`, `abilities` (each as `<kind>:<id>`), or `none: true`.",
    }
  }

  // An explicit `none` names no ability: it is answered before the catalog of the machine is
  // read, because a session that needs no optional craft domain or skill has nothing to look up
  // (SRQ-AIA-013).
  if (isNone) {
    return { ok: true, abilities: [], requests, isNone: true }
  }

  const catalog: AbilityCatalog | undefined =
    options.validAbilities !== undefined || options.focusProfiles !== undefined
      ? {
          abilities: options.validAbilities ?? [],
          focusProfiles: options.focusProfiles ?? {},
        }
      : resolveAbilityCatalog({ env: options.env, ide: options.ide })

  if (!catalog) {
    return {
      ok: false,
      text:
        "The catalog of the abilities is not there: rizzstructions writes it from the registry of the targets. " +
        "Name the abilities that the registry holds, or let rizzstructions publish the catalog first.",
    }
  }

  let profileAbilities: readonly string[] = []
  if (profile !== undefined) {
    if (!Object.prototype.hasOwnProperty.call(catalog.focusProfiles, profile)) {
      const validProfiles = Object.keys(catalog.focusProfiles).sort()
      const listed = validProfiles.length > 0 ? validProfiles.join(", ") : "(none)"
      const wayOut = unknownProfileHint(profile, catalog, validProfiles)
      return {
        ok: false,
        text: `Unknown focus profile "${profile}". Valid focus profiles: ${listed}.${wayOut}`,
      }
    }
    profileAbilities = catalog.focusProfiles[profile]
  }

  const combined = [...new Set([...profileAbilities, ...named])]
  const unknown = unknownAbilities(combined, catalog.abilities)
  if (unknown.length > 0) {
    // A catalog that holds no ability at all names no list: the session of an agentic IDE
    // without native skills has nothing to choose from, and the way out is the empty focus.
    const existing =
      catalog.abilities.length > 0
        ? `The abilities that exist: ${catalog.abilities.join(", ")}.`
        : "The catalog of this session holds no ability: pass `none: true` for work that needs no optional craft domain or skill."
    return {
      ok: false,
      text: `These abilities do not exist: ${unknown.join(", ")}. ${existing}`,
    }
  }

  // Preserve active `target:*` project handbooks across `focus_work` calls that change only craft
  // domains/profiles/skills without naming a replacement target.
  const preservedTargets = combined.some((ability) => ability.startsWith("target:"))
    ? []
    : preservedTargetAbilities(options.recorded?.abilities, options.activeTargets, catalog.abilities)

  return { ok: true, abilities: [...new Set([...preservedTargets, ...combined])], requests, isNone: false }
}

/** Recovery hint appended when an unknown `profile` is passed to `focus_work`. */
function unknownProfileHint(
  profile: string,
  catalog: AbilityCatalog,
  validProfiles: readonly string[],
): string {
  const sameName = catalog.abilities.filter(
    (ability) => ability === profile || ability.slice(ability.indexOf(":") + 1) === profile,
  )
  if (sameName.length > 0) {
    return ` "${profile}" is an ability: pass abilities: ${JSON.stringify(sameName)}.`
  }
  if (validProfiles.length > 0) return ""
  if (catalog.abilities.length > 0) {
    return ` Available abilities: ${catalog.abilities.join(", ")} (or none: true).`
  }
  return " Pass `none: true` for work that needs no optional craft domain or skill."
}

/** Valid `target:*` handbooks carried from the recorded focus (or active session handbooks) when unchanged. */
function preservedTargetAbilities(
  recorded: readonly string[] | undefined,
  activeTargets: readonly string[] | undefined,
  catalogAbilities: readonly string[],
): string[] {
  const valid = new Set(catalogAbilities)
  const fromRecorded = (recorded ?? []).filter((ability) => ability.startsWith("target:") && valid.has(ability))
  if (fromRecorded.length > 0) return fromRecorded
  return (activeTargets ?? []).filter((ability) => ability.startsWith("target:") && valid.has(ability))
}

/**
 * Name the abilities the work of the session needs.
 *
 * The tool refuses an unknown profile or ability and answers with the valid options so the agent
 * can recover cleanly.
 */
export function runFocusWork(args: unknown, options: FocusWorkOptions): FocusWorkOutcome {
  const resolved = resolveFocusInput(args, { ...options, recorded: readFocus(options.session, options.env) })
  if (!resolved.ok) return { ok: false, text: resolved.text }
  const focus: WorkFocus = {
    requests: resolved.requests,
    abilities: resolved.abilities,
    setAt: options.now?.() ?? Date.now(),
    toolCalls: 0,
  }
  writeFocus(options.session, focus, options.env)
  return {
    ok: true,
    text: resolved.isNone
      ? "The focus of the session is now: none (no optional craft domains or skills)."
      : `The focus of the session is now: ${focus.abilities.join(", ")}.`,
    focus,
  }
}

/** The list of texts of one argument, or `undefined` when the argument is not a list. */
function readStringList(args: Record<string, unknown>, name: string): string[] | undefined {
  const value = args[name]
  if (!Array.isArray(value)) return undefined
  const texts = value.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
  return texts.map((entry) => entry.trim())
}
