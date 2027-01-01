/**
 * CLI handler for `ide-adapter tools <status|enable|disable>`.
 *
 * Updates global, per-IDE, per-tool, and per-tool-per-IDE toggles atomically in the Cmoniq tools
 * registry via `@cmoniq/cmoniq-config`, eliminating hand-edited JSON from setup prompts and daily
 * workflows.
 */
import {
  CMONIQ_DISABLED_ENV,
  cmoniqToolsPath,
  isCmoniqToolEnabledForIde,
  readCmoniqToolsRegistry,
  writeCmoniqToolsRegistry,
  type CmoniqIdeToggle,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import { AGENTIC_IDES, type AgenticIde } from "./events.js"

const TOOLS_USAGE = `Usage: ide-adapter tools <command> [tool] [options]

Commands:
  status   Show global, per-IDE, and per-tool enablement in the Cmoniq tools registry
  enable   Enable Cmoniq globally, for one IDE (--ide), for one tool, or one tool in one IDE
  disable  Disable Cmoniq for one IDE (--ide), one tool, one tool in one IDE, or globally (--all)

Options:
  --ide <id>   Scope toggle or status to one IDE: ${AGENTIC_IDES.join(", ")}
  --all        With disable: switch off every Cmoniq tool in every IDE
  --json       Emit machine-readable JSON output
  --help, -h   Show this usage and exit
`

const TOOLS_SUBCOMMANDS = new Set(["status", "enable", "disable"])

interface ParsedToolsArgs {
  readonly subcommand: "status" | "enable" | "disable"
  readonly tool?: string
  readonly ide?: AgenticIde
  readonly all: boolean
  readonly json: boolean
}

function isAgenticIde(value: string): value is AgenticIde {
  return (AGENTIC_IDES as readonly string[]).includes(value)
}

function parseToolsArgs(
  argv: readonly string[],
): ParsedToolsArgs | { readonly error: string } | { readonly help: true } {
  const [subcommand, ...rest] = argv
  if (!subcommand || subcommand === "--help" || subcommand === "-h") return { help: true }
  if (!TOOLS_SUBCOMMANDS.has(subcommand)) {
    return { error: `Unknown tools subcommand "${subcommand}". Expected one of: status, enable, disable.` }
  }
  let tool: string | undefined
  let ide: AgenticIde | undefined
  let all = false
  let json = false

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    if (arg === "--help" || arg === "-h") return { help: true }
    if (arg === "--json") {
      json = true
      continue
    }
    if (arg === "--all") {
      if (subcommand !== "disable") {
        return { error: `--all belongs to "ide-adapter tools disable". Way out: run "ide-adapter tools ${subcommand}" without it.` }
      }
      all = true
      continue
    }
    if (arg === "--ide") {
      const raw = rest[index + 1]
      if (!raw || raw.startsWith("-")) {
        return { error: `Missing value for --ide. Valid IDEs: ${AGENTIC_IDES.join(", ")}. Way out: run "ide-adapter tools --help".` }
      }
      index += 1
      if (!isAgenticIde(raw)) {
        return { error: `Unknown IDE "${raw}". Valid IDEs: ${AGENTIC_IDES.join(", ")}. Way out: run "ide-adapter tools --help".` }
      }
      ide = raw
      continue
    }
    if (arg.startsWith("-")) {
      return {
        error: `Unknown option "${arg}". Valid options: --ide <ide>, --all, --json, --help, -h. Way out: run "ide-adapter tools --help".`,
      }
    }
    if (tool !== undefined) {
      return { error: `Unexpected extra argument "${arg}". Pass at most one tool name.` }
    }
    tool = arg.trim()
  }
  return { subcommand: subcommand as ParsedToolsArgs["subcommand"], tool, ide, all, json }
}

/** The sentence that names the registered tools. */
function registeredToolsSentence(registry: CmoniqToolsRegistry): string {
  const known = Object.keys(registry.tools).sort()
  return known.length > 0 ? `Registered tools: ${known.join(", ")}.` : "No tools are registered yet."
}

/** The error of a tool name that the registry does not hold, or `undefined` for a registered tool. */
export function unregisteredToolError(registry: CmoniqToolsRegistry, tool: string): string | undefined {
  if (Object.hasOwn(registry.tools, tool)) return undefined
  return `Tool "${tool}" is not registered in the Cmoniq tools registry. ${registeredToolsSentence(registry)}`
}

/** The refusal of a `disable` whose scope is missing or contradictory, or `undefined` for a clear scope. */
function disableScopeRefusal(parsed: ParsedToolsArgs, registry: CmoniqToolsRegistry): string | undefined {
  if (parsed.subcommand !== "disable") return undefined
  const scoped = parsed.tool !== undefined || parsed.ide !== undefined
  if (scoped !== parsed.all) return undefined
  const cause = scoped ? "--all cannot be combined with a tool or --ide." : "No tool, no --ide and no --all was named."
  return (
    `REFUSED: ${cause} Nothing was changed. ${registeredToolsSentence(registry)}\n` +
    "To disable one tool, run: ide-adapter tools disable <tool>\n" +
    "To disable every tool in every IDE, run: ide-adapter tools disable --all\n"
  )
}

/** Build the updated registry after applying an enable/disable toggle at one of the 4 scopes. */
export function applyToolToggle(
  registry: CmoniqToolsRegistry,
  options: { readonly enabled: boolean; readonly tool?: string; readonly ide?: AgenticIde },
): { readonly ok: true; readonly scope: string; readonly registry: CmoniqToolsRegistry } | { readonly ok: false; readonly error: string } {
  const { enabled, tool, ide } = options

  if (tool === undefined && ide === undefined) {
    return { ok: true, scope: "global", registry: { ...registry, enabled } }
  }

  if (tool === undefined && ide !== undefined) {
    const existingIde: CmoniqIdeToggle = registry.ides?.[ide] ?? {}
    return {
      ok: true,
      scope: `ide:${ide}`,
      registry: {
        ...registry,
        ides: { ...(registry.ides ?? {}), [ide]: { ...existingIde, enabled } },
      },
    }
  }

  const toolName = tool as string
  const unregistered = unregisteredToolError(registry, toolName)
  if (unregistered !== undefined) return { ok: false, error: unregistered }
  const existingTool = registry.tools[toolName]
  if (ide === undefined) {
    return {
      ok: true,
      scope: `tool:${toolName}`,
      registry: {
        ...registry,
        tools: { ...registry.tools, [toolName]: { ...existingTool, enabled } },
      },
    }
  }

  return {
    ok: true,
    scope: `tool:${toolName}:ide:${ide}`,
    registry: {
      ...registry,
      tools: {
        ...registry.tools,
        [toolName]: {
          ...existingTool,
          ides: { ...(existingTool.ides ?? {}), [ide]: enabled },
        },
      },
    },
  }
}

/** Run `ide-adapter tools <status|enable|disable>`. */
export function runToolsCli(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): number {
  const parsed = parseToolsArgs(argv)
  if ("help" in parsed) {
    process.stdout.write(TOOLS_USAGE)
    return 0
  }
  if ("error" in parsed) {
    process.stderr.write(`REFUSED: ${parsed.error}\n${TOOLS_USAGE}`)
    return 2
  }

  const registryPath = cmoniqToolsPath(env)
  const registry = readCmoniqToolsRegistry(registryPath)

  if (parsed.subcommand === "status") {
    const unregistered = parsed.tool === undefined ? undefined : unregisteredToolError(registry, parsed.tool)
    if (unregistered !== undefined) {
      process.stderr.write(`ERROR: ${unregistered}\n`)
      return 1
    }
    const idesToCheck = parsed.ide ? [parsed.ide] : [...AGENTIC_IDES]
    const envDisabled = env[CMONIQ_DISABLED_ENV]?.trim() === "1"
    const tools = Object.keys(registry.tools)
      .sort()
      .filter((name) => parsed.tool === undefined || name === parsed.tool)
      .map((name) => {
        const entry = registry.tools[name]
        const effectiveByIde = Object.fromEntries(
          idesToCheck.map((ide) => [ide, isCmoniqToolEnabledForIde(registry, { ide, tool: name, env })]),
        )
        return {
          name,
          package: entry.package ?? null,
          enabled: entry.enabled !== false,
          governedBy: entry.governedBy ?? null,
          hasMcpServer: entry.mcpServer !== undefined,
          ides: entry.ides ?? {},
          effectiveByIde,
        }
      })
    const payload = {
      registryPath,
      envDisabled,
      globalEnabled: registry.enabled !== false,
      ides: Object.fromEntries(
        idesToCheck.map((ide) => [ide, { enabled: registry.ides?.[ide]?.enabled !== false }]),
      ),
      tools,
    }
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
      return 0
    }
    process.stdout.write(`Registry: ${registryPath}\n`)
    process.stdout.write(`Global: ${payload.globalEnabled ? "enabled" : "disabled"}${envDisabled ? " (overridden by CMONIQ_DISABLED=1)" : ""}\n`)
    process.stdout.write(
      `IDEs: ${idesToCheck.map((ide) => `${ide}=${payload.ides[ide].enabled ? "enabled" : "disabled"}`).join(", ")}\n`,
    )
    if (tools.length === 0) {
      process.stdout.write("Tools: (none)\n")
      return 0
    }
    process.stdout.write("Tools:\n")
    for (const item of tools) {
      const gov = item.governedBy ? `, governedBy=${item.governedBy}` : ""
      const mcp = item.hasMcpServer ? ", mcp" : ""
      const ideSummary = idesToCheck.map((ide) => `${ide}:${item.effectiveByIde[ide] ? "on" : "off"}`).join(" ")
      process.stdout.write(`  - ${item.name} (${item.enabled ? "enabled" : "disabled"}${gov}${mcp}) [${ideSummary}]\n`)
    }
    return 0
  }

  const scopeRefusal = disableScopeRefusal(parsed, registry)
  if (scopeRefusal !== undefined) {
    process.stderr.write(scopeRefusal)
    return 2
  }

  const enabled = parsed.subcommand === "enable"
  const updated = applyToolToggle(registry, { enabled, tool: parsed.tool, ide: parsed.ide })
  if (!updated.ok) {
    process.stderr.write(`ERROR: ${updated.error}\n`)
    return 1
  }
  writeCmoniqToolsRegistry(registryPath, updated.registry)
  const payload = {
    command: parsed.subcommand,
    scope: updated.scope,
    enabled,
    registryPath,
  }
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  } else {
    process.stdout.write(`Updated ${updated.scope} -> ${enabled ? "enabled" : "disabled"} in ${registryPath}\n`)
  }
  return 0
}
