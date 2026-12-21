import { readAbilityCatalog } from "./ability-catalog.js"
import { unknownAbilities } from "./abilities.js"
import { writeFocus, type WorkFocus } from "./focus-store.js"

/** The name of the tool that names what the work of a session needs. */
export const FOCUS_WORK_TOOL_NAME = "focus_work"

/** What the agent reads before it calls the tool. */
export const FOCUS_WORK_DESCRIPTION = [
  "Name the abilities the work of this session needs.",
  "An ability is one thing the work needs:",
  "`domain:<id>` (a craft domain with all its rizzes),",
  "`skill:<id>` (one skill),",
  "`reminder:<id>` (one reminder),",
  "`target:<id>` (the develop scope of a project handbook),",
  "`use:<id>` (the usage manual of a project handbook).",
  "Call it before the first change of the session and after the work moves on;",
  "the session is handed only what the focus names.",
].join(" ")

/** The arguments the tool takes. */
export const FOCUS_WORK_ARGUMENT_SCHEMA = {
  type: "object",
  properties: {
    abilities: {
      type: "array",
      items: { type: "string" },
      description: "The abilities the work of the session needs, each as `<kind>:<id>`.",
    },
    requests: {
      type: "array",
      items: { type: "string" },
      description: "The ids of the requests the work serves now.",
    },
  },
  required: ["abilities"],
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
  /** The environment the state directory is taken from. */
  readonly env?: NodeJS.ProcessEnv
  /** The clock, so that a test can hold the time still. */
  readonly now?: () => number
}

/** What the tool answers. */
export interface FocusWorkOutcome {
  /** Whether the focus was set. */
  readonly ok: boolean
  /** The text the agent reads. */
  readonly text: string
  /** The focus that was set, when it was set. */
  readonly focus?: WorkFocus
}

/**
 * Name the abilities the work of the session needs.
 *
 * The tool refuses a name that does not exist and answers with the names it does not know, so
 * that the agent can name them again.
 */
export function runFocusWork(args: unknown, options: FocusWorkOptions): FocusWorkOutcome {
  const named = readStringList(args, "abilities")
  if (!named || named.length === 0) {
    return {
      ok: false,
      text: "The tool needs `abilities`: the list of the abilities the work needs, each as `<kind>:<id>`.",
    }
  }
  const valid = options.validAbilities ?? readAbilityCatalog(options.env)
  if (!valid) {
    return {
      ok: false,
      text:
        "The catalog of the abilities is not there: rizzstructions writes it from the registry of the targets. " +
        "Name the abilities that the registry holds, or let rizzstructions publish the catalog first.",
    }
  }
  const unknown = unknownAbilities(named, valid)
  if (unknown.length > 0) {
    return {
      ok: false,
      text: `These abilities do not exist: ${unknown.join(", ")}. The abilities that exist: ${valid.join(", ")}.`,
    }
  }
  const focus: WorkFocus = {
    requests: readStringList(args, "requests") ?? [],
    abilities: named,
    setAt: options.now?.() ?? Date.now(),
    toolCalls: 0,
  }
  writeFocus(options.session, focus, options.env)
  return {
    ok: true,
    text: `The focus of the session is now: ${focus.abilities.join(", ")}.`,
    focus,
  }
}

/** The list of texts of one argument, or `undefined` when the argument is not a list. */
function readStringList(args: unknown, name: string): string[] | undefined {
  if (typeof args !== "object" || args === null) return undefined
  const value = (args as Record<string, unknown>)[name]
  if (!Array.isArray(value)) return undefined
  const texts = value.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
  return texts.map((entry) => entry.trim())
}
