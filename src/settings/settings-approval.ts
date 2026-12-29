/**
 * Whether a tool call of an agent approves permission entries.
 *
 * Every Cmoniq tool that has the group `ide` hands it to the command line of ide-adapter, so the
 * same approval has many spellings: `ide-adapter settings approve`, `rizzstructions ide settings
 * approve`, `node <path>/cli.js ide settings approve`. The words behind the program are the same in
 * all of them, and they decide here. wotter runs the approval as a step of a plan.
 */
import type { ToolBeforeEvent } from "../events.js"
import { listRunCommands } from "../shell-command/list-run-commands.js"

/** The approval runs with the call, or later as a step of the plan that the call asks wotter for. */
export type SettingsApproval = "with-the-call" | "with-a-wotter-plan"

/** The switch that adds the approval to a plan, on the command line of wotter. */
const WOTTER_PLAN_FLAG = "--approve-settings"

/** The agent tool of wotter that makes a plan; every adapter names it `mcp__<server>__wotter_plan`. */
const WOTTER_PLAN_TOOL = "__wotter_plan"

/** How a tool call approves permission entries, when it does. */
export function settingsApprovalOf(event: ToolBeforeEvent): SettingsApproval | undefined {
  if (event.tool.endsWith(WOTTER_PLAN_TOOL) && event.input?.approveSettings === true) return "with-a-wotter-plan"
  if (event.command === undefined) return undefined
  const commands = listRunCommands(event.command)
  if (commands.some(runsSettingsApprove)) return "with-the-call"
  return commands.some((words) => words.includes(WOTTER_PLAN_FLAG)) ? "with-a-wotter-plan" : undefined
}

/** Whether a command holds the words `settings` and `approve` in this order; an option can stand between them. */
function runsSettingsApprove(words: readonly string[]): boolean {
  const group = words.indexOf("settings")
  return group !== -1 && words.includes("approve", group + 1)
}
