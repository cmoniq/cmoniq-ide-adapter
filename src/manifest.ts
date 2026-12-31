/**
 * Read-only loader for the machine-wide `~/.config/cmoniq/cmoniq-tools.json` registry.
 *
 * The registry itself is a plain JSON file outside of ide-adapter: any tool (IDE-hooked or
 * not, Node or otherwise) reads and writes it directly. ide-adapter only reads entries that
 * declare `ideHooks` and skips missing or broken modules so an uninstalled tool never breaks
 * a session. The format of the registry and its reader live in `@cmoniq/cmoniq-config`.
 */
import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"
import {
  cmoniqToolsPath as sharedCmoniqToolsPath,
  readCmoniqToolsRegistry as sharedReadCmoniqToolsRegistry,
  type CmoniqToolEntry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import type { Logger } from "./logging.js"
import { orderTools, type Tool } from "./tool.js"

/** One IDE hook factory declared by a tool in `cmoniq-tools.json`. */
export interface RegisteredIdeHook {
  /** Tool key in `cmoniq-tools.json` (for example `rizzstructions`). */
  readonly tool: string
  /** Hook identifier for diagnostics. */
  readonly id: string
  /** Absolute path to the ESM module exporting the tool factory. */
  readonly entry: string
  /** Exported zero-arg factory name returning a `Tool`. */
  readonly create: string
}

/** Options for reading or loading tools from `cmoniq-tools.json`. */
export interface LoadRegisteredToolsOptions {
  /** Environment used to resolve `CMONIQ_TOOLS_FILE` or `XDG_CONFIG_HOME`. */
  readonly env?: NodeJS.ProcessEnv
  /** Optional logger for malformed manifests or missing modules. */
  readonly logger?: Logger
}

/** Resolve the path to `cmoniq-tools.json`. */
export function cmoniqToolsPath(env: NodeJS.ProcessEnv = process.env): string {
  return sharedCmoniqToolsPath(env)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/**
 * The IDE hooks of one tool, as the registry holds them.
 *
 * The registry is a file a tool writes, so the shape of a hook is checked here and not in
 * the shared library: a hook that names no module is skipped, not loaded.
 */
function rawIdeHooks(tool: CmoniqToolEntry): readonly unknown[] {
  const hooks: unknown = tool.ideHooks
  return Array.isArray(hooks) ? hooks : []
}

/**
 * Read all enabled `ideHooks` declared in `cmoniq-tools.json`.
 *
 * Non-IDE tools (entries without `ideHooks`) are ignored cleanly. A registry that cannot be
 * read returns an empty list so IDE sessions always fail open.
 */
export function readRegisteredIdeHooks(options: LoadRegisteredToolsOptions = {}): RegisteredIdeHook[] {
  const manifestPath = cmoniqToolsPath(options.env)

  let registry: CmoniqToolsRegistry
  try {
    registry = sharedReadCmoniqToolsRegistry(manifestPath)
  } catch (err) {
    options.logger?.warn("cmoniq-tools manifest unreadable", {
      path: manifestPath,
      error: err instanceof Error ? err.message : String(err),
    })
    return []
  }

  const hooks: RegisteredIdeHook[] = []
  for (const [toolName, rawTool] of Object.entries(registry.tools)) {
    if (rawTool.enabled === false) continue
    for (const rawHook of rawIdeHooks(rawTool)) {
      if (!isRecord(rawHook)) continue
      if (rawHook.enabled === false) continue
      const entry = typeof rawHook.entry === "string" ? rawHook.entry.trim() : ""
      const create = typeof rawHook.create === "string" ? rawHook.create.trim() : ""
      if (!entry || !create) {
        options.logger?.warn("skipping malformed ideHook entry", { tool: toolName, path: manifestPath })
        continue
      }
      const id = typeof rawHook.id === "string" && rawHook.id.trim() ? rawHook.id.trim() : toolName
      hooks.push({ tool: toolName, id, entry, create })
    }
  }
  return hooks
}

/**
 * Import and instantiate every enabled IDE hook declared in `cmoniq-tools.json`.
 *
 * Missing files, missing exports, or throwing factories are skipped with a warning so a
 * partially uninstalled tool never prevents other tools or the IDE session from running.
 */
export async function loadRegisteredIdeTools(options: LoadRegisteredToolsOptions = {}): Promise<Tool[]> {
  const hooks = readRegisteredIdeHooks(options)
  const modules = new Map<string, Record<string, unknown> | null>()
  const tools: Tool[] = []

  for (const hook of hooks) {
    let mod = modules.get(hook.entry)
    if (mod === undefined) {
      if (!existsSync(hook.entry)) {
        options.logger?.warn("registered IDE tool entry missing on disk", {
          tool: hook.tool,
          id: hook.id,
          entry: hook.entry,
        })
        modules.set(hook.entry, null)
        continue
      }
      try {
        // connection: outside — a hook module, which the entry of its tool in the registry proves
        mod = (await import(pathToFileURL(hook.entry).href)) as Record<string, unknown>
        modules.set(hook.entry, mod)
      } catch (err) {
        options.logger?.warn("failed to import registered IDE tool", {
          tool: hook.tool,
          id: hook.id,
          entry: hook.entry,
          error: err instanceof Error ? err.message : String(err),
        })
        modules.set(hook.entry, null)
        continue
      }
    }
    if (!mod) continue

    const factory = mod[hook.create]
    if (typeof factory !== "function") {
      options.logger?.warn("registered IDE tool factory missing", {
        tool: hook.tool,
        id: hook.id,
        create: hook.create,
        entry: hook.entry,
      })
      continue
    }

    try {
      const instance = (factory as () => Tool)()
      if (instance && typeof instance.handle === "function") {
        tools.push(withRegistryTool(instance, hook.tool))
      }
    } catch (err) {
      options.logger?.warn("registered IDE tool factory threw", {
        tool: hook.tool,
        id: hook.id,
        create: hook.create,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return orderTools(tools)
}

/** Attach the owning `cmoniq-tools.json` key without mutating the factory-returned tool. */
function withRegistryTool(tool: Tool, registryTool: string): Tool {
  if (tool.registryTool === registryTool) return tool
  return {
    id: tool.id,
    registryTool,
    ...(tool.observational === undefined ? {} : { observational: tool.observational }),
    ...(tool.order === undefined ? {} : { order: tool.order }),
    ...(tool.attach === undefined ? {} : { attach: (host) => tool.attach!(host) }),
    handle: (event, context) => tool.handle(event, context),
    ...(tool.report === undefined ? {} : { report: (report) => tool.report!(report) }),
    ...(tool.onHandoff === undefined ? {} : { onHandoff: (outcome) => tool.onHandoff!(outcome) }),
  }
}
