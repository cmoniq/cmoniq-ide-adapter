import type { Adapter } from "../adapter.js"
import {
  carryClaudeCode,
  carryClaudeCodeDetailed,
  claudeCodeCannotCarry,
} from "./claude-code-carry.js"
import {
  CLAUDE_CODE_IDE,
  CLAUDE_CODE_VERSION,
  translateClaudeCodePayload,
} from "./claude-code-translate.js"

export { CLAUDE_CODE_IDE, CLAUDE_CODE_VERSION } from "./claude-code-translate.js"
export {
  carryClaudeCode,
  carryClaudeCodeDetailed,
  claudeCodeCannotCarry,
} from "./claude-code-carry.js"
export { translateClaudeCodePayload } from "./claude-code-translate.js"

/**
 * The adapter of Claude Code.
 *
 * The payload of Claude Code is parsed here and nowhere else: a tool never sees it.
 */
export function createClaudeCodeAdapter(): Adapter {
  return {
    ide: CLAUDE_CODE_IDE,
    version: CLAUDE_CODE_VERSION,
    translate: translateClaudeCodePayload,
    cannotCarry: claudeCodeCannotCarry,
    carry: carryClaudeCode,
    carryWithOutcomes: carryClaudeCodeDetailed,
  }
}
