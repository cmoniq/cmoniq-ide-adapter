/**
 * The settings of the agent, as a tool of the interface.
 *
 * The start of a session re-applies the approved entries that are missing in the files of the
 * front ends of Antigravity and in the settings file of Claude Code, and says one line when
 * proposals wait for an approval. The configuration of OpenCode lives in the repository, so the
 * adapter reads it and writes nothing: the start of a session reports the drift between the lock
 * and `opencode.json`.
 *
 * The guard of the lock: an agent that approves permission entries, through any Cmoniq tool, gets
 * the question of the developer with the diff of the approval, and an agent that edits the lock of
 * the approved entries is refused - the lock holds the decision of the developer.
 */
import { basename, resolve } from "node:path"

import { approvedEntries, approvedSettingsPath, newProposals, retiredEntries } from "../settings/agent-settings.js"
import {
  antigravityTargetEntries,
  mergeAntigravityFile,
  missingAntigravityEntries,
} from "../settings/antigravity.js"
import {
  antigravityHooksDrift,
  antigravityHooksTargets,
  mergeAntigravityHooksFile,
} from "../settings/antigravity-subagent-hook.js"
import { claudeCodeDrift, claudeCodeFile, mergeClaudeCodeFile } from "../settings/claude-code.js"
import { openCodeDrift, openCodeFile } from "../settings/opencode.js"
import { settingsApprovalOf } from "../settings/settings-approval.js"
import { shellCommandWrites } from "../shell-command/judge-shell-command.js"
import type { Action } from "../actions.js"
import type { AgenticIde, Event, ToolBeforeEvent } from "../events.js"
import type { ActionReport, Tool } from "../tool.js"

/** What the developer has to know besides the diff when wotter approves: the diff can grow until then. */
const WOTTER_PLAN_NOTE =
  "wotter approves when it applies the plan, so the entries of the tools that the plan installs come on top."

/** What an agent reads that edits the lock. */
const LOCK_REFUSAL =
  "The lock of the approved permissions is the decision of the developer: an agent does not edit it. " +
  "Run `ide-adapter settings approve` to let the developer decide."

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
  for (const [frontEnd, path] of antigravityTargetEntries(env)) {
    if (missingAntigravityEntries(path, frontEnd, entries).length === 0) continue
    // The merge keeps every entry the lock holds; the entries the adapter owned before are the
    // approved ones now, so nothing is removed here.
    mergeAntigravityFile(path, frontEnd, entries, entries)
  }
  for (const target of antigravityHooksTargets(env)) {
    if (antigravityHooksDrift(target.path, entries, target).length === 0) continue
    mergeAntigravityHooksFile(target.path, entries, entries, target)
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
        "The lock of the approved permissions is the decision of the developer: ask the developer to run the command in a terminal, or to continue in an agentic IDE that asks.",
    },
  ]
}

/**
 * The actions of a tool call of an agent: the question about an approval and the refusal of an
 * edit of the lock.
 */
function toolBeforeActions(event: ToolBeforeEvent, env: NodeJS.ProcessEnv): readonly Action[] {
  const lockPath = approvedSettingsPath(env)
  const refusal = refusalOfLockEdit(event, lockPath)
  if (refusal !== undefined) return [{ kind: "refuse", reason: refusal }]
  const approval = settingsApprovalOf(event)
  if (approval === undefined) return []
  const diff = approvalReason(env)
  return [
    {
      kind: "ask",
      reason: approval === "with-a-wotter-plan" ? `${diff}\n${WOTTER_PLAN_NOTE}` : diff,
      action: "ide-adapter settings approve",
      resources: [lockPath],
      forced: true,
    },
  ]
}

/** Why a call of an agent is refused: the call edits the lock, or a command that can write names the lock. */
function refusalOfLockEdit(event: ToolBeforeEvent, lockPath: string): string | undefined {
  const edits = event.path !== undefined && resolve(event.cwd ?? process.cwd(), event.path) === lockPath
  if (edits || event.command?.includes(lockPath)) return LOCK_REFUSAL
  // The name is enough: a command can spell the folder in too many ways (`~`, `$HOME`, `cd`, a variable).
  const name = basename(lockPath, ".json")
  if (event.command === undefined || !event.command.includes(name) || !shellCommandWrites(event.command)) return undefined
  return `${LOCK_REFUSAL} This command names ${name} and can write: to read the lock, run a command that only reads, such as \`cat\`, on its own.`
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
