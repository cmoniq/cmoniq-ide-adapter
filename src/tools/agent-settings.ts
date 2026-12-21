/**
 * The settings of the agent, as a tool of the interface.
 *
 * The start of a session re-applies the approved entries that are missing in the files of the
 * front ends of Antigravity and in the settings file of Claude Code, and says one line when
 * proposals wait for an approval. The configuration of OpenCode lives in the repository, so the
 * adapter reads it and writes nothing: the start of a session reports the drift between the lock
 * and `opencode.json`.
 *
 * The guard of the lock: an agent that runs `ide-adapter settings approve` gets the question of
 * the developer with the diff of the approval, and an agent that edits the lock of the approved
 * entries is refused - the lock holds the decision of the developer.
 */
import { approvedEntries, approvedSettingsPath, newProposals, retiredEntries } from "../settings/agent-settings.js"
import { antigravityFiles, mergeAntigravityFile, missingAntigravityEntries } from "../settings/antigravity.js"
import { claudeCodeDrift, claudeCodeFile, mergeClaudeCodeFile } from "../settings/claude-code.js"
import { openCodeDrift, openCodeFile } from "../settings/opencode.js"
import type { Action } from "../actions.js"
import type { AgenticIde, Event, ToolBeforeEvent } from "../events.js"
import type { ActionReport, Tool } from "../tool.js"

/**
 * The front ends of Antigravity whose settings file keeps the entries the adapter writes.
 *
 * The overwrite test of the CLI of Antigravity 1.5.27 says so: a session that runs a command,
 * that asks for a permission and that changes the model does not rewrite the settings file, so
 * the entries the adapter writes stay in it. The file of the desktop is the shared configuration
 * of Antigravity, whose write of the permission rules keeps the fields the app does not know, so
 * the entries stay in it as well.
 */
const FRONT_ENDS_WITH_THE_RE_APPLY: readonly ("cli" | "desktop")[] = ["cli", "desktop"]

/** The commands of an agent that approve the settings of the agent. */
const APPROVE_COMMANDS: readonly RegExp[] = [
  /(^|[\s;&|])ide-adapter\s+settings\s+approve(\s|$)/,
  /(^|[\s;&|])[^\s]*cli\.js\s+settings\s+approve(\s|$)/,
]

/** How the tool reads the files of the IDEs and the lock. */
export interface AgentSettingsOptions {
  /** The environment of the session: the files of the IDEs and the lock live under it. */
  readonly env?: NodeJS.ProcessEnv
}

/** The settings of the agent, as a tool of the interface. */
export function createAgentSettingsTool(options: AgentSettingsOptions = {}): Tool {
  const env = options.env ?? process.env
  return {
    id: "agent-settings",
    handle(event: Event): readonly Action[] {
      if (event.kind === "session.start") return sessionStartActions(event.ide, env)
      if (event.kind === "tool.before") return toolBeforeActions(event, env)
      return []
    },
    report(report: ActionReport): readonly Action[] {
      return refusalOfUncarriedQuestion(report)
    },
  }
}

/**
 * The actions of the start of a session: the re-apply and the notices.
 *
 * The re-apply touches the files the adapter owns: the front ends of Antigravity and the
 * settings file of Claude Code. OpenCode holds its permissions in a file of the repository, so
 * the adapter reads that file and writes nothing - it reports the drift.
 */
function sessionStartActions(ide: AgenticIde, env: NodeJS.ProcessEnv): readonly Action[] {
  if (ide === "antigravity") reapplyApprovedEntries(env)
  if (ide === "claude-code") reapplyClaudeCodeEntries(env)
  const actions: Action[] = []
  const drift = ide === "opencode" ? openCodeDriftNotice(env) : undefined
  if (drift !== undefined) actions.push({ kind: "say", text: drift })
  const notice = proposalsNotice(env)
  if (notice !== undefined) actions.push({ kind: "say", text: notice })
  return actions
}

/** Write the approved entries that are missing in the files of the front ends of Antigravity. */
function reapplyApprovedEntries(env: NodeJS.ProcessEnv): void {
  const entries = approvedEntries(env)
  if (entries.length === 0) return
  const files = antigravityFiles(env)
  for (const frontEnd of FRONT_ENDS_WITH_THE_RE_APPLY) {
    const path = files[frontEnd]
    if (missingAntigravityEntries(path, frontEnd, entries).length === 0) continue
    // The merge keeps every entry the lock holds; the entries the adapter owned before are the
    // approved ones now, so nothing is removed here.
    mergeAntigravityFile(path, frontEnd, entries, entries)
  }
}

/**
 * Write the approved entries that are missing in the settings file of Claude Code.
 *
 * The file belongs to the developer: only the entries of the lock are written, every other key
 * of the file stays as it is, and the file is left alone when it already holds them.
 */
function reapplyClaudeCodeEntries(env: NodeJS.ProcessEnv): void {
  const entries = approvedEntries(env)
  if (entries.length === 0) return
  const path = claudeCodeFile(env)
  if (claudeCodeDrift(path, entries).length === 0) return
  // The merge keeps every entry the lock holds; the entries the adapter owned before are the
  // approved ones now, so nothing is removed here.
  mergeClaudeCodeFile(path, entries, entries)
}

/**
 * The one line that tells the developer that the permissions of OpenCode drift from the lock.
 *
 * The configuration of OpenCode is in the repository and under git, so the drift is reported
 * and not written away: the developer edits `opencode.json` and git carries the change.
 */
function openCodeDriftNotice(env: NodeJS.ProcessEnv): string | undefined {
  const entries = approvedEntries(env)
  if (entries.length === 0) return undefined
  const path = openCodeFile(env)
  const missing = openCodeDrift(path, entries)
  if (missing.length === 0) return undefined
  return `ide-adapter: ${missing.length} permission entries of the lock are missing in ${path} (the file is in the repository: edit it there).`
}

/** The one line that tells the developer that proposals wait for an approval. */
function proposalsNotice(env: NodeJS.ProcessEnv): string | undefined {
  const waiting = newProposals(env)
  if (waiting.length === 0) return undefined
  return `ide-adapter: ${waiting.length} permission entries wait for an approval (ide-adapter settings plan).`
}

/**
 * The refusal of a call whose question the agentic IDE cannot carry.
 *
 * The interface tells the tool which action the agentic IDE cannot carry and which agentic IDE
 * it is (SRQ-AIA-003). The tool refuses the call: the lock holds the decision of the developer,
 * and the question needs an agentic IDE that can ask.
 */
function refusalOfUncarriedQuestion(report: ActionReport): readonly Action[] {
  if (report.action.kind !== "ask") return []
  return [
    {
      kind: "refuse",
      reason:
        `ide-adapter cannot carry the question of the approval in ${report.ide}: ${report.reason}. ` +
        "The lock of the approved permissions is the decision of the developer: approve the entries in an agentic IDE that asks, or run `ide-adapter settings approve` yourself.",
    },
  ]
}

/**
 * The actions of a tool call of an agent: the question about an approval and the refusal of an
 * edit of the lock.
 */
function toolBeforeActions(event: ToolBeforeEvent, env: NodeJS.ProcessEnv): readonly Action[] {
  const lockPath = approvedSettingsPath(env)
  if (event.path === lockPath || (event.command !== undefined && event.command.includes(lockPath))) {
    return [
      {
        kind: "refuse",
        reason:
          "The lock of the approved permissions is the decision of the developer: an agent does not edit it. " +
          "Run `ide-adapter settings approve` to let the developer decide.",
      },
    ]
  }
  const command = event.command ?? ""
  if (!APPROVE_COMMANDS.some((pattern) => pattern.test(command))) return []
  return [
    {
      kind: "ask",
      reason: approvalReason(env),
      action: "ide-adapter settings approve",
      resources: [lockPath],
      forced: true,
    },
  ]
}

/** The reason the developer reads: the diff of what an approval would change. */
export function approvalReason(env: NodeJS.ProcessEnv = process.env): string {
  const added = newProposals(env)
  const retired = retiredEntries(env)
  const lines = [`An agent wants to approve ${added.length} permission entries and to retire ${retired.length}:`]
  for (const entry of added) lines.push(`+ ${entry.effect} ${entry.kind}(${entry.resource})`)
  for (const entry of retired) lines.push(`- ${entry.effect} ${entry.kind}(${entry.resource})`)
  return lines.join("\n")
}
