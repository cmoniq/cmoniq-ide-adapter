import type { Adapter } from "../adapter.js"
import {
  answerWithTexts,
  antigravityCannotCarry,
  carryAntigravity,
  carryAntigravityDetailed,
} from "./antigravity-carry.js"
import { takeHeldTexts } from "./antigravity-held-texts.js"
import {
  ANTIGRAVITY_VERSION,
  translateAntigravityPayload,
} from "./antigravity-translate.js"

export { ANTIGRAVITY_VERSION, translateAntigravityPayload } from "./antigravity-translate.js"
export {
  antigravityCannotCarry,
  carryAntigravity,
  carryAntigravityDetailed,
} from "./antigravity-carry.js"

/** The adapter of Antigravity: the CLI `agy` and its hooks. */
export function createAntigravityAdapter(): Adapter {
  return {
    ide: "antigravity",
    version: ANTIGRAVITY_VERSION,
    supportsContextMarks: false,
    translate: translateAntigravityPayload,
    cannotCarry: antigravityCannotCarry,
    carry: carryAntigravity,
    carryWithOutcomes: carryAntigravityDetailed,
    heldTexts: { take: takeHeldTexts, answer: answerWithTexts },
  }
}
