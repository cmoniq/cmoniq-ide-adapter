import type { Adapter } from "../adapter.js"
import { antigravityCannotCarry, carryAntigravity } from "./antigravity-carry.js"
import {
  ANTIGRAVITY_VERSION,
  translateAntigravityPayload,
} from "./antigravity-translate.js"

export { ANTIGRAVITY_VERSION, translateAntigravityPayload } from "./antigravity-translate.js"
export { antigravityCannotCarry, carryAntigravity } from "./antigravity-carry.js"

/** The adapter of Antigravity: the CLI `agy` and its hooks. */
export function createAntigravityAdapter(): Adapter {
  return {
    ide: "antigravity",
    version: ANTIGRAVITY_VERSION,
    translate: translateAntigravityPayload,
    cannotCarry: antigravityCannotCarry,
    carry: carryAntigravity,
  }
}
