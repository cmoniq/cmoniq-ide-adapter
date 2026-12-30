import type { Adapter } from "../adapter.js"
import {
  carryOpenCode,
  carryOpenCodeDetailed,
  openCodeCannotCarry,
  type OpenCodeContext,
} from "./opencode-carry.js"
import { createOpenCodeEventTranslator } from "../programs/opencode-events.js"
import { OPENCODE_VERSION, translateOpenCodePayload } from "./opencode-translate.js"

/** How the adapter of OpenCode is set up. */
export interface OpenCodeAdapterOptions {
  /** The directory the session works in - the field of the event of the start of a session. */
  readonly cwd?: string
}

/**
 * The adapter of OpenCode.
 *
 * The context of OpenCode is needed to carry a text into the session, so the adapter holds
 * it; the tests hand it a context that records what it was asked to carry.
 *
 * The adapter holds one translator of the bus of OpenCode: the translator remembers the tool
 * of a call that is running and the arguments it was made with, so the events that follow the
 * start of a call know them.
 */
export function createOpenCodeAdapter(
  ctx: OpenCodeContext,
  options: OpenCodeAdapterOptions = {},
): Adapter {
  const bus = createOpenCodeEventTranslator({ cwd: options.cwd })
  return {
    ide: "opencode",
    version: OPENCODE_VERSION,
    translate: (payload) => translateOpenCodePayload(payload, bus),
    cannotCarry: openCodeCannotCarry,
    carry: (actions, context) => carryOpenCode(actions, context, ctx),
    carryWithOutcomes: (actions, context) => carryOpenCodeDetailed(actions, context, ctx),
  }
}
