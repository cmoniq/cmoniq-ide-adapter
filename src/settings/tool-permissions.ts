/**
 * The permissions of one tool, for a tool that sets itself up.
 *
 * `settings approve` takes in what every tool of the machine and the personal file ask for. A person
 * who sets up one tool agrees to the permissions of that tool only, so nothing else is written here.
 *
 * Codex takes the permission from the MCP entry of the tool (`approvalMode`), and OpenCode keeps its
 * settings itself, so neither of them has a file to write here.
 */
import type { AgenticIde } from "../events.js"
import { antigravityTargetEntries, mergeAntigravityFile, missingAntigravityEntries } from "./antigravity.js"
import { approvedEntries, keyOf, toolProposals, writeApprovedEntries, type PermissionEntry } from "./agent-settings.js"
import { claudeCodeDrift, claudeCodeFile, mergeClaudeCodeFile } from "./claude-code.js"

/** What the tool asks for in its registry entry. */
function entriesOfTool(tool: string, env: NodeJS.ProcessEnv): PermissionEntry[] {
  return toolProposals(env).flatMap((proposal) => (proposal.tool === tool ? [proposal.entry] : []))
}

function mergeInto(ides: readonly AgenticIde[], entries: readonly PermissionEntry[], owned: readonly PermissionEntry[], env: NodeJS.ProcessEnv): void {
  if (ides.includes("claude-code")) mergeClaudeCodeFile(claudeCodeFile(env), entries, owned)
  if (!ides.includes("antigravity")) return
  for (const [frontEnd, path] of antigravityTargetEntries(env)) mergeAntigravityFile(path, frontEnd, entries, owned)
}

/** Approve what one tool asks for and write it into the settings of these agentic IDEs. */
export function allowToolPermissions(tool: string, ides: readonly AgenticIde[], env: NodeJS.ProcessEnv = process.env): void {
  const entries = entriesOfTool(tool, env)
  const approved = approvedEntries(env)
  const known = new Set(approved.map(keyOf))
  writeApprovedEntries([...approved, ...entries.filter((entry) => !known.has(keyOf(entry)))], env)
  mergeInto(ides, entries, [], env)
}

/** Take back what one tool asks for. Call it while the tool is still in the registry. */
export function withdrawToolPermissions(tool: string, ides: readonly AgenticIde[], env: NodeJS.ProcessEnv = process.env): void {
  const entries = entriesOfTool(tool, env)
  if (entries.length === 0) return
  const withdrawn = new Set(entries.map(keyOf))
  writeApprovedEntries(approvedEntries(env).filter((entry) => !withdrawn.has(keyOf(entry))), env)
  mergeInto(ides, [], entries, env)
}

/** Whether an agentic IDE holds every permission that one tool asks for. */
export function hasToolPermissions(tool: string, ide: AgenticIde, env: NodeJS.ProcessEnv = process.env): boolean {
  const entries = entriesOfTool(tool, env)
  if (ide === "claude-code") return claudeCodeDrift(claudeCodeFile(env), entries).length === 0
  if (ide === "antigravity") return antigravityTargetEntries(env).every(([frontEnd, path]) => missingAntigravityEntries(path, frontEnd, entries).length === 0)
  return true
}
