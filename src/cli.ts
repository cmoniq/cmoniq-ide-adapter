#!/usr/bin/env node
/**
 * The command line of the adapter: the settings of the agent.
 *
 * `settings plan` shows what the tools and the personal file ask for, with the translations of
 * Antigravity, Claude Code, OpenCode and Codex; `settings approve` writes the lock of the
 * approved entries and merges it into the IDE files (leaving git-managed OpenCode untouched and
 * reporting any drift); `settings status` reports pending/retired proposals and per-IDE drift;
 * `settings adopt` removes the grants of Antigravity that an approved rule already covers.
 */
import { readFileSync, realpathSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readConnectionData, readMapExtension } from "@cmoniq/cmoniq-config"
import { formatDoctorConnectionLines, inspectDoctorConnections } from "@cmoniq/cmoniq-map"
import {
  approvedEntries,
  newProposals,
  personalProposals,
  planProposals,
  retiredEntries,
  toolProposals,
  writeApprovedEntries,
  type PermissionEntry,
} from "./settings/agent-settings.js"
import {
  antigravityRule,
  antigravityTargetEntries,
  adoptAntigravityFile,
  mergeAntigravityFile,
} from "./settings/antigravity.js"
import {
  antigravityHooksDrift,
  antigravityHooksTargets,
  mergeAntigravityHooksFile,
} from "./settings/antigravity-subagent-hook.js"
import { claudeCodeDrift, claudeCodeFile, claudeCodeRule, mergeClaudeCodeFile } from "./settings/claude-code.js"
import { codexDrift, codexFiles, codexPrefixRule, mergeCodexFiles } from "./settings/codex.js"
import { openCodeDrift, openCodeFile, openCodePermission } from "./settings/opencode.js"
import { checkClaudeToolSearchEnv } from "./mcp/check-claude-tool-search.js"
import { runMcpCli } from "./mcp/cli-mcp.js"
import { inspectIdePlugins } from "./plugin-slot/inspect-ide-plugins.js"
import { runQuotaCliAsync, runQuotaCliSync } from "./quota/cli-quota.js"
import { runToolsCli } from "./tools-cli.js"
import { IDE_ADAPTER_USAGE } from "./usage.js"

const SETTINGS_SUBCOMMANDS = new Set(["plan", "approve", "status", "adopt"])

/** Whether the argument is the help flag of the command line. */
function isHelpFlag(arg: string | undefined): boolean {
  return arg === "--help" || arg === "-h"
}

function isVersionFlag(arg: string | undefined): boolean {
  return arg === "--version" || arg === "-V"
}

/** Package version read from package.json (one source per fact). */
function packageVersion(): string {
  const manifestPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../package.json")
  const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown }
  return typeof parsed.version === "string" && parsed.version.trim() !== "" ? parsed.version.trim() : "0.0.0"
}

/** The usage of the group `doctor`. */
const DOCTOR_USAGE = "Usage: ide-adapter doctor [--json] [--help | -h]\n"

/** The usage of the group `settings`. */
const SETTINGS_USAGE = `Usage: ide-adapter settings <plan|approve|status|adopt> [options]

Commands:
  plan     Show the permission proposals of the tools and the personal file (read-only)
  approve  Write the lock of the approved entries and merge it into the IDE files
  status   Report the pending proposals and the drift of every IDE
  adopt    Remove the grants of Antigravity that an approved rule already covers

Options:
  --help, -h   Show this usage and exit
`

/** Run the command line; prints usage/version and exits 0 on --help/--version, exits 2 on usage errors. */
export function runCli(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): number {
  const [command, subcommand, ...rest] = argv
  if (command === undefined || isHelpFlag(command)) {
    process.stdout.write(IDE_ADAPTER_USAGE)
    return 0
  }
  if (isVersionFlag(command)) {
    if (argv.length > 1) {
      process.stderr.write(
        `REFUSED: Unexpected argument "${argv[1]}" after ${command}.\n  Way out: run "ide-adapter ${command}".\n`,
      )
      return 2
    }
    process.stdout.write(`${packageVersion()}\n`)
    return 0
  }
  if (command === "mcp") {
    return runMcpCli(argv.slice(1), env)
  }
  if (command === "tools") {
    return runToolsCli(argv.slice(1), env)
  }
  if (command === "quota") {
    return runQuotaCliSync(argv.slice(1), env)
  }
  if (command === "doctor") {
    return doctorCommand(argv.slice(1), env)
  }
  if (command !== "settings") {
    process.stderr.write(
      `REFUSED: Unknown command "${command}". Expected one of: settings, mcp, tools, quota, doctor.\n  Way out: run "ide-adapter --help".\n${IDE_ADAPTER_USAGE}`,
    )
    return 2
  }
  if (isHelpFlag(subcommand)) {
    process.stdout.write(SETTINGS_USAGE)
    return 0
  }
  if (subcommand === undefined) {
    process.stdout.write(SETTINGS_USAGE)
    return 0
  }
  if (!SETTINGS_SUBCOMMANDS.has(subcommand)) {
    process.stderr.write(
      `REFUSED: Unknown settings subcommand "${subcommand}". Expected one of: ${[...SETTINGS_SUBCOMMANDS].join(", ")}.\n  Way out: run "ide-adapter settings --help".\n${SETTINGS_USAGE}`,
    )
    return 2
  }
  if (rest.length > 0) {
    if (rest.length === 1 && isHelpFlag(rest[0])) {
      process.stdout.write(SETTINGS_USAGE)
      return 0
    }
    const unexpected = rest.find((arg) => !isHelpFlag(arg)) ?? rest[0]
    process.stderr.write(
      `REFUSED: Unknown option "${unexpected}" for "ide-adapter settings ${subcommand}".\n  Valid options: --help, -h\n  Way out: run "ide-adapter settings --help".\n${SETTINGS_USAGE}`,
    )
    return 2
  }
  switch (subcommand) {
    case "plan":
      return planCommand(env)
    case "approve":
      return approveCommand(env)
    case "status":
      return statusCommand(env)
    case "adopt":
      return adoptCommand(env)
    default:
      process.stderr.write(SETTINGS_USAGE)
      return 2
  }
}

/** Format one proposal with its per-IDE translations. */
function lineOf(entry: PermissionEntry): string {
  const parts: string[] = []
  if (entry.kind === "subagent") {
    parts.push(`antigravity=hooks.json:block-subagents(${entry.resource})`)
  } else {
    parts.push(`antigravity=${antigravityRule(entry)}`)
  }
  const claude = claudeCodeRule(entry)
  if (claude) parts.push(`claude=${claude}`)
  const oc = openCodePermission(entry)
  if (oc) parts.push(`opencode=${oc.action}:${oc.resource}`)
  const codex = codexPrefixRule(entry)
  if (codex) parts.push(`codex=${codex}`)
  return `${entry.effect.padEnd(5)} ${parts.join(" | ")}`
}

/** The lines that name the approved entries that the next approval retires. */
function retiredLinesOf(retired: readonly PermissionEntry[]): string {
  return retired.map((entry) => `  - ${entry.effect} ${entry.kind}(${entry.resource})\n`).join("")
}

/** Show the proposals, with what the lock holds already and what an approval would retire. */
function planCommand(env: NodeJS.ProcessEnv): number {
  const tools = toolProposals(env)
  const personal = personalProposals(env)
  const approved = new Set(approvedEntries(env).map((entry) => `${entry.kind}:${entry.resource}:${entry.effect}`))
  process.stdout.write("The tools ask for:\n")
  for (const proposal of tools) {
    const known = approved.has(`${proposal.entry.kind}:${proposal.entry.resource}:${proposal.entry.effect}`)
    process.stdout.write(`  ${known ? "[approved]" : "[proposed]"} ${proposal.tool}: ${lineOf(proposal.entry)}\n`)
  }
  process.stdout.write("The personal file asks for:\n")
  for (const entry of personal) {
    const known = approved.has(`${entry.kind}:${entry.resource}:${entry.effect}`)
    process.stdout.write(`  ${known ? "[approved]" : "[proposed]"} ${lineOf(entry)}\n`)
  }
  const retired = retiredEntries(env)
  if (retired.length > 0) process.stdout.write(`An approval retires:\n${retiredLinesOf(retired)}`)
  return 0
}

/** Write the lock of the approved entries and merge it into Antigravity, Claude Code and Codex. */
function approveCommand(env: NodeJS.ProcessEnv): number {
  const owned = approvedEntries(env)
  const entries = planProposals(env)
  const lockPath = writeApprovedEntries(entries, env)
  process.stdout.write(`The approved entries are in ${lockPath}\n`)

  for (const [frontEnd, path] of antigravityTargetEntries(env)) {
    const report = mergeAntigravityFile(path, frontEnd, entries, owned)
    process.stdout.write(
      `${path}: ${report.written.length} written, ${report.unchanged.length} in step, ${report.removed.length} removed\n`,
    )
  }

  for (const target of antigravityHooksTargets(env)) {
    const report = mergeAntigravityHooksFile(target.path, entries, owned, target)
    if (report.action !== "unchanged" || entries.some((entry) => entry.kind === "subagent")) {
      process.stdout.write(`${target.path}: block-subagents ${report.action}\n`)
    }
  }

  const claudePath = claudeCodeFile(env)
  const claudeReport = mergeClaudeCodeFile(claudePath, entries, owned)
  process.stdout.write(
    `${claudePath}: ${claudeReport.written.length} written, ${claudeReport.unchanged.length} in step, ${claudeReport.removed.length} removed\n`,
  )

  const codex = codexFiles(env)
  const codexReport = mergeCodexFiles(codex, entries)
  const codexConfigNotes = [
    codexReport.approvalPolicy ? `approval_policy=${codexReport.approvalPolicy}` : "",
    codexReport.sandboxMode ? `sandbox_mode=${codexReport.sandboxMode}` : "",
  ].filter((note) => note !== "")
  process.stdout.write(
    `${codex.rules}: ${codexReport.rulesCount} rules written` +
      (codexConfigNotes.length > 0 ? `; ${codex.config}: ${codexConfigNotes.join(", ")}` : "") +
      "\n",
  )

  const ocPath = openCodeFile(env)
  const ocMissing = openCodeDrift(ocPath, entries)
  if (ocMissing.length === 0) {
    process.stdout.write(`${ocPath}: in step (git-managed)\n`)
  } else {
    process.stdout.write(`${ocPath}: ${ocMissing.length} entries drift (git-managed, edit in repo)\n`)
  }
  return 0
}

/** Report pending/retired proposals and per-IDE drift against the approved lock. */
function statusCommand(env: NodeJS.ProcessEnv): number {
  const approved = approvedEntries(env)
  const waiting = newProposals(env)
  const retired = retiredEntries(env)
  process.stdout.write(`The lock holds ${approved.length} approved entries.\n`)
  if (waiting.length > 0) process.stdout.write(`${waiting.length} proposals wait for an approval.\n`)
  if (retired.length > 0) {
    process.stdout.write(`${retired.length} approved entries are retired by the next approval:\n${retiredLinesOf(retired)}`)
  }

  for (const target of antigravityHooksTargets(env)) {
    const hooksMissing = antigravityHooksDrift(target.path, approved, target)
    if (hooksMissing.length > 0) {
      process.stdout.write(`Antigravity hooks drift: ${hooksMissing.join(", ")} in ${target.path}.\n`)
    }
  }
  const claudeMissing = claudeCodeDrift(claudeCodeFile(env), approved)
  if (claudeMissing.length > 0) {
    process.stdout.write(`Claude Code drift: ${claudeMissing.length} missing entries.\n`)
  }
  const ocMissing = openCodeDrift(openCodeFile(env), approved)
  if (ocMissing.length > 0) {
    process.stdout.write(`OpenCode drift: ${ocMissing.length} missing entries in ${openCodeFile(env)}.\n`)
  }
  const codexMissing = codexDrift(codexFiles(env), approved)
  if (codexMissing.length > 0) {
    process.stdout.write(`Codex drift: ${codexMissing.length} missing entries.\n`)
  }
  return 0
}

/** Inspect IDE plugin slots and emit environment warnings (e.g. non-Anthropic Claude Code ToolSearch). */
function doctorCommand(argv: readonly string[], env: NodeJS.ProcessEnv): number {
  let json = false
  for (const arg of argv) {
    if (isHelpFlag(arg)) {
      process.stdout.write(DOCTOR_USAGE)
      return 0
    }
    if (arg === "--json") {
      json = true
      continue
    }
    process.stderr.write(
      `REFUSED: Unknown option "${arg}" for "ide-adapter doctor".\n  Valid options: --json, --help, -h\n  Way out: run "ide-adapter doctor --help".\n${DOCTOR_USAGE}`,
    )
    return 2
  }

  const inspection = inspectIdePlugins({ env })
  const toolSearchWarning = checkClaudeToolSearchEnv(env)
  const warnings = toolSearchWarning ? [toolSearchWarning] : []
  const ok = inspection.slots.every((slot) => slot.installed && slot.pending.length === 0)
  const connections = inspectDoctorConnections(
    "ide-adapter",
    () => readConnectionData(env),
    () => readMapExtension(env),
  )

  if (json) {
    process.stdout.write(`${JSON.stringify({ command: "doctor", ok, slots: inspection.slots, warnings, connections }, null, 2)}\n`)
    return ok ? 0 : 1
  }
  if (inspection.slots.length === 0) {
    process.stdout.write("No installed agentic IDEs detected.\n")
  } else {
    for (const slot of inspection.slots) {
      const state = slot.installed && slot.pending.length === 0 ? "ok" : "fail"
      process.stdout.write(`  [${state}] ${slot.ide}: ${slot.root}\n`)
      for (const note of slot.pending) process.stdout.write(`    pending: ${note}\n`)
    }
  }
  for (const warning of warnings) {
    process.stdout.write(`  [warn] ${warning.code}: ${warning.message}\n    Fix: ${warning.remediation}\n`)
  }
  for (const line of formatDoctorConnectionLines(connections)) {
    process.stdout.write(`  [map] ${line}\n`)
  }
  return ok ? 0 : 1
}

/**
 * Remove the grants of Antigravity that an approved rule already covers.
 *
 * The grant of a person that an approved rule covers is redundant; the grants that no approved
 * rule covers stay.
 */
function adoptCommand(env: NodeJS.ProcessEnv): number {
  const entries = approvedEntries(env)
  for (const [frontEnd, path] of antigravityTargetEntries(env)) {
    const report = adoptAntigravityFile(path, frontEnd, entries)
    process.stdout.write(`${path}: ${report.removed.length} redundant grants removed, ${report.kept.length} kept\n`)
    for (const rule of report.removed) process.stdout.write(`  removed ${rule}\n`)
  }
  return 0
}

/**
 * Whether this module is the program the command line names.
 *
 * The command line of an npm bin holds a symlink, and the module URL of this file holds the
 * path behind it: the symlink is resolved before the two are compared, so the command runs
 * when it is called through the bin of the package (SRQ-AIA-020).
 */
function isDirectInvocation(): boolean {
  const entry = process.argv[1]
  if (typeof entry !== "string" || entry.length === 0) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href
  } catch {
    // NOTE: a command line that names a path that is gone is no invocation of this program.
    return false
  }
}

/** Async entrypoint supporting streaming `quota ingest` alongside all synchronous commands. */
export async function runCliAsync(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (argv[0] === "quota") {
    return await runQuotaCliAsync(argv.slice(1), env)
  }
  return runCli(argv, env)
}

if (isDirectInvocation()) {
  runCliAsync(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
