/** The names under which the IDEs offer the tools that write a file and the tools that run a command. */

/** The tools that write a file by hand. */
const WRITING_TOOLS: ReadonlySet<string> = new Set([
  "write",
  "edit",
  "patch",
  "multiedit",
  "multi_edit",
  "apply_patch",
  "notebookedit",
  "notebook_edit",
  "write_file",
  "edit_file",
  "create_file",
  "str_replace_editor",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
])

const SHELL_TOOLS: ReadonlySet<string> = new Set(["shell", "bash", "run_command", "execute_command", "terminal"])

/** The IDEs spell one name in several ways: `Write`, `edit-file`, `edit_file`. */
function plainName(tool: string | undefined): string {
  return (tool ?? "").trim().toLowerCase().replaceAll("-", "_")
}

/** Whether a tool writes a file by hand. */
export function isWritingTool(tool: string | undefined): boolean {
  return WRITING_TOOLS.has(plainName(tool))
}

/** Whether a tool runs a shell command. */
export function isShellTool(tool: string | undefined): boolean {
  return SHELL_TOOLS.has(plainName(tool))
}

/** The MCP server that a tool belongs to: the adapters name such a tool `mcp__<server>__<tool>` in every IDE. */
export function mcpServerOf(tool: string | undefined): string | undefined {
  return /^mcp__(.+?)__/.exec(tool ?? "")?.[1]
}

/** The shell command in the arguments of a tool call; empty when the arguments hold none. */
export function shellCommandOf(input: Record<string, unknown>): string {
  if (typeof input.command === "string") return input.command
  if (typeof input.CommandLine === "string") return input.CommandLine
  return ""
}
