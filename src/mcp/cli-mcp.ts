/**
 * CLI handler for `ide-adapter mcp <plan|wire|unwire|status>`.
 *
 * Manages opt-in MCP server wiring across Claude Code, Antigravity, Codex, and git-managed
 * OpenCode (drift-only) from neutral `mcpServer` declarations in the Cmoniq tools registry.
 */
import { cmoniqToolsPath, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { AGENTIC_IDES, type AgenticIde } from "../events.js"
import { detectInstalledIdes } from "../plugin-slot/ide-plugin-descriptions.js"
import { mcpServerWired } from "../skills/mcp-wiring.js"
import { unregisteredToolError } from "../tools-cli.js"
import { checkClaudeToolSearchEnv } from "./check-claude-tool-search.js"
import {
  declaredMcpServers,
  desiredMcpServersForIde,
  readOwnedMcpServers,
  writeOwnedMcpServers,
  type ResolvedMcpServer,
} from "./mcp-registry.js"
import {
  mcpConfigFileForIde,
  mcpDriftForIde,
  mergeCodexMcpFile,
  mergeJsonMcpFile,
  openCodeMcpEntry,
  type McpMergeReport,
} from "./mcp-writers.js"

const MCP_USAGE = `Usage: ide-adapter mcp <command> [options]

Commands:
  plan     Show declared Cmoniq MCP servers and planned per-IDE changes (read-only)
  wire     Merge Cmoniq MCP server entries into IDE configs (OpenCode is drift-only)
  unwire   Remove owned Cmoniq MCP server entries from IDE configs
  status   Report wired/unwired state and drift across IDEs (read-only)

Options:
  --ide <id1,id2>   Target specific IDE(s): ${AGENTIC_IDES.join(", ")} (default: detected IDEs)
  --tool <name>     Scope to a single registered Cmoniq tool
  --dry-run         Preview wire/unwire changes without modifying files
  --json            Emit machine-readable JSON output
  --help, -h        Show this usage and exit
`

const MCP_SUBCOMMANDS = new Set(["plan", "wire", "unwire", "status"])

interface ParsedMcpArgs {
  readonly subcommand: string
  readonly ides?: readonly AgenticIde[]
  readonly tool?: string
  readonly dryRun: boolean
  readonly json: boolean
}

function isAgenticIde(value: string): value is AgenticIde {
  return (AGENTIC_IDES as readonly string[]).includes(value)
}

function parseMcpArgs(argv: readonly string[]): ParsedMcpArgs | { readonly error: string } | { readonly help: true } {
  const [subcommand, ...rest] = argv
  if (!subcommand || subcommand === "--help" || subcommand === "-h") return { help: true }
  if (!MCP_SUBCOMMANDS.has(subcommand)) {
    return { error: `Unknown mcp subcommand "${subcommand}". Expected one of: plan, wire, unwire, status.` }
  }
  let ides: AgenticIde[] | undefined
  let tool: string | undefined
  let dryRun = false
  let json = false

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    if (arg === "--help" || arg === "-h") return { help: true }
    if (arg === "--dry-run") {
      dryRun = true
      continue
    }
    if (arg === "--json") {
      json = true
      continue
    }
    if (arg === "--ide") {
      const raw = rest[index + 1]
      if (!raw || raw.startsWith("-")) {
        return { error: `Missing value for --ide. Valid IDEs: ${AGENTIC_IDES.join(", ")}. Way out: run "ide-adapter mcp --help".` }
      }
      index += 1
      const parsed = raw.split(",").map((part) => part.trim()).filter(Boolean)
      if (parsed.length === 0) return { error: `Empty --ide list. Valid IDEs: ${AGENTIC_IDES.join(", ")}. Way out: run "ide-adapter mcp --help".` }
      for (const item of parsed) {
        if (!isAgenticIde(item)) {
          return { error: `Unknown IDE "${item}". Valid IDEs: ${AGENTIC_IDES.join(", ")}. Way out: run "ide-adapter mcp --help".` }
        }
      }
      ides = [...new Set([...(ides ?? []), ...(parsed as AgenticIde[])])]
      continue
    }
    if (arg === "--tool") {
      const raw = rest[index + 1]
      if (!raw || raw.startsWith("-")) return { error: 'Missing value for --tool. Way out: run "ide-adapter mcp --help".' }
      index += 1
      tool = raw.trim()
      continue
    }
    return {
      error: `Unknown option "${arg}". Valid options: --ide <ides>, --tool <name>, --dry-run, --json, --help, -h. Way out: run "ide-adapter mcp --help".`,
    }
  }
  return { subcommand, ides, tool, dryRun, json }
}

/** Resolve target IDEs: explicit `--ide`, else detected IDEs on this machine. */
function resolveTargetIdes(explicit: readonly AgenticIde[] | undefined, env: NodeJS.ProcessEnv): AgenticIde[] {
  if (explicit !== undefined) return [...explicit]
  return detectInstalledIdes(env)
}

/** Merge desired servers into one IDE file, keeping OpenCode strictly read-only. */
function applyMcpForIde(
  ide: AgenticIde,
  env: NodeJS.ProcessEnv,
  desired: readonly ResolvedMcpServer[],
  retireNames: readonly string[],
  dryRun: boolean,
): McpMergeReport {
  const path = mcpConfigFileForIde(ide, env)
  if (ide === "opencode") {
    const { drifted } = mcpDriftForIde("opencode", env, desired)
    return { ide, path, written: [], unchanged: desired.map((d) => d.name).filter((n) => !drifted.includes(n)), removed: [], readOnly: true }
  }
  if (ide === "codex") return mergeCodexMcpFile(path, desired, retireNames, { dryRun })
  return mergeJsonMcpFile(ide, path, desired, retireNames, { dryRun })
}

/** Run `ide-adapter mcp <plan|wire|unwire|status>`. */
export function runMcpCli(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): number {
  const parsed = parseMcpArgs(argv)
  if ("help" in parsed) {
    process.stdout.write(MCP_USAGE)
    return 0
  }
  if ("error" in parsed) {
    process.stderr.write(`REFUSED: ${parsed.error}\n${MCP_USAGE}`)
    return 2
  }

  // NOTE: `unwire` checks the name below: it may remove the recorded server of a tool that has left the registry.
  if (parsed.tool !== undefined && parsed.subcommand !== "unwire") {
    const unregistered = unregisteredToolError(readCmoniqToolsRegistry(cmoniqToolsPath(env)), parsed.tool)
    if (unregistered !== undefined) {
      process.stderr.write(`ERROR: ${unregistered}\n`)
      return 1
    }
  }

  const targetIdes = resolveTargetIdes(parsed.ides, env)
  const declared = declaredMcpServers(env)
  const owned = readOwnedMcpServers(env)

  if (parsed.subcommand === "plan" || parsed.subcommand === "status") {
    const ideReports = targetIdes.map((ide) => {
      const desired = desiredMcpServersForIde(ide, env, parsed.tool)
      const { path, drifted } = mcpDriftForIde(ide, env, desired)
      const servers = desired.map((server) => ({
        name: server.name,
        command: server.command,
        args: server.args,
        wired: mcpServerWired(ide, server.name, env),
        drifted: drifted.includes(server.name),
        ...(ide === "opencode" ? { opencodeEntry: openCodeMcpEntry(server) } : {}),
      }))
      return { ide, path, readOnly: ide === "opencode", desiredCount: desired.length, drifted, servers }
    })
    const warnings = targetIdes.includes("claude-code")
      ? [checkClaudeToolSearchEnv(env)].filter((w): w is NonNullable<typeof w> => w !== undefined)
      : []
    const payload = {
      command: parsed.subcommand,
      owned,
      declared: declared.map((d) => ({ name: d.name, suppressedBy: d.suppressedBy })),
      ides: ideReports,
      warnings,
    }
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
      return 0
    }
    process.stdout.write(`Declared Cmoniq MCP servers (${declared.length}):\n`)
    for (const item of declared) {
      const note = item.suppressedBy.length > 0 ? ` [suppressed: ${item.suppressedBy.join(", ")} active]` : ""
      process.stdout.write(`  - ${item.name}: ${[item.server.command, ...(item.server.args ?? [])].join(" ")}${note}\n`)
    }
    if (ideReports.length === 0) {
      process.stdout.write("No installed IDEs detected (pass --ide <id> to target an IDE explicitly).\n")
      return 0
    }
    for (const report of ideReports) {
      const mode = report.readOnly ? " (git-managed, drift-only)" : ""
      process.stdout.write(`${report.ide} (${report.path})${mode}:\n`)
      if (report.servers.length === 0) {
        process.stdout.write("  (no active Cmoniq MCP servers)\n")
        continue
      }
      for (const s of report.servers) {
        const state = s.drifted ? "drift/missing" : s.wired ? "wired" : "unwired"
        process.stdout.write(`  [${state}] ${s.name}\n`)
      }
    }
    for (const warning of warnings) {
      process.stdout.write(`WARNING: ${warning.message}\n  Fix: ${warning.remediation}\n`)
    }
    return 0
  }

  if (parsed.subcommand === "wire") {
    const reports: Array<McpMergeReport & { readonly drifted?: readonly string[] }> = []
    const newlyOwned = new Set(owned)
    for (const ide of targetIdes) {
      const desired = desiredMcpServersForIde(ide, env, parsed.tool)
      for (const server of desired) newlyOwned.add(server.name)
      const retireNames = parsed.tool !== undefined ? [] : owned
      const report = applyMcpForIde(ide, env, desired, retireNames, parsed.dryRun)
      const driftInfo = ide === "opencode" ? { drifted: mcpDriftForIde("opencode", env, desired).drifted } : {}
      reports.push({ ...report, ...driftInfo })
    }
    const finalOwned =
      parsed.tool !== undefined || parsed.ides !== undefined
        ? [...newlyOwned].sort()
        : [...new Set(targetIdes.flatMap((ide) => desiredMcpServersForIde(ide, env).map((d) => d.name)))].sort()
    const lockPath = !parsed.dryRun && targetIdes.some((ide) => ide !== "opencode") ? writeOwnedMcpServers(finalOwned, env) : null
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify({ command: "wire", dryRun: parsed.dryRun, lockPath, owned: finalOwned, reports }, null, 2)}\n`)
      return 0
    }
    if (reports.length === 0) {
      process.stdout.write("No installed IDEs detected (pass --ide <id> to target an IDE explicitly).\n")
      return 0
    }
    for (const report of reports) {
      if (report.readOnly) {
        const missingCount = report.drifted?.length ?? 0
        process.stdout.write(`${report.ide} (${report.path}): ${missingCount === 0 ? "in step" : `${missingCount} server(s) drift`} (git-managed, edit in repo)\n`)
      } else {
        const prefix = parsed.dryRun ? "[dry-run] " : ""
        process.stdout.write(`${prefix}${report.ide} (${report.path}): ${report.written.length} written, ${report.unchanged.length} in step, ${report.removed.length} removed\n`)
      }
    }
    return 0
  }

  // unwire
  const removable = [...new Set([...owned, ...declared.map((d) => d.name)])].sort()
  if (parsed.tool !== undefined && !removable.includes(parsed.tool)) {
    const suffix = removable.length > 0 ? `Removable servers: ${removable.join(", ")}.` : "There are no removable servers."
    process.stderr.write(
      `ERROR: "${parsed.tool}" is neither declared by a Cmoniq tool nor recorded as written by ide-adapter, so it stays. ${suffix}\n`,
    )
    return 1
  }
  const removeSet = parsed.tool !== undefined ? [parsed.tool] : removable
  const reports: McpMergeReport[] = []
  for (const ide of targetIdes) {
    reports.push(applyMcpForIde(ide, env, [], removeSet, parsed.dryRun))
  }
  const remainingOwned = parsed.tool !== undefined ? owned.filter((name) => name !== parsed.tool) : []
  const lockPath = !parsed.dryRun && parsed.ides === undefined ? writeOwnedMcpServers(remainingOwned, env) : null
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify({ command: "unwire", dryRun: parsed.dryRun, lockPath, owned: remainingOwned, reports }, null, 2)}\n`)
    return 0
  }
  if (reports.length === 0) {
    process.stdout.write("No installed IDEs detected (pass --ide <id> to target an IDE explicitly).\n")
    return 0
  }
  for (const report of reports) {
    if (report.readOnly) {
      process.stdout.write(`${report.ide} (${report.path}): skipped (git-managed, edit in repo)\n`)
    } else {
      const prefix = parsed.dryRun ? "[dry-run] " : ""
      process.stdout.write(`${prefix}${report.ide} (${report.path}): ${report.removed.length} removed\n`)
    }
  }
  return 0
}
