import { contextReceipt } from "./context-receipt.js"
import type { Adapter } from "../adapter.js"
import { carryCodex, carryCodexDetailed, codexCannotCarry } from "./codex-carry.js"
import { CODEX_IDE, CODEX_VERSION, translateCodexPayload } from "./codex-translate.js"

export { CODEX_IDE, CODEX_VERSION, translateCodexPayload } from "./codex-translate.js"
export { carryCodex, carryCodexDetailed, codexCannotCarry } from "./codex-carry.js"

/**
 * The adapter of Codex - the CLI and the ChatGPT desktop app, which run the same hooks.
 *
 * The payload of Codex is parsed here and nowhere else: a tool never sees it.
 */
export function createCodexAdapter(env: NodeJS.ProcessEnv = process.env): Adapter {
  return {
    ide: CODEX_IDE,
    version: CODEX_VERSION,
    supportsContextMarks: false,
    translate(payload) {
      contextReceipt(payload, env)
      return translateCodexPayload(payload)
    },
    cannotCarry: codexCannotCarry,
    carry(actions, context) {
      const answer = carryCodex(actions, context)
      if (answer) contextReceipt(context.payload, env, answer)
      return answer
    },
    carryWithOutcomes(actions, context) {
      const detailed = carryCodexDetailed(actions, context)
      if (detailed.answer) contextReceipt(context.payload, env, detailed.answer)
      return detailed
    },
  }
}
