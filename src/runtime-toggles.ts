/**
 * Live mtime-cached evaluator for Cmoniq runtime off-switch and per-IDE/per-tool toggles.
 *
 * Reads `~/.config/cmoniq/cmoniq-tools.json` through `@cmoniq/cmoniq-config` and fails open
 * on malformed files so IDE sessions never break.
 */
import { statSync } from "node:fs"
import {
  cmoniqToolsPath,
  isCmoniqToolEnabledForIde,
  readCmoniqToolsRegistry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "./events.js"
import type { Logger } from "./logging.js"

/** Empty registry representing default-enabled state when no file exists or parsing fails. */
const EMPTY_REGISTRY: CmoniqToolsRegistry = { version: 1, tools: {} }

/** Stamp token representing a missing tools registry file. */
const MISSING_STAMP = "missing"

/** Maximum distinct registry paths cached in memory by one process. */
const MAX_CACHED_PATHS = 16

interface CachedRegistryEntry {
  readonly stamp: string
  readonly registry: CmoniqToolsRegistry
}

const registryCache = new Map<string, CachedRegistryEntry>()

/** Options for evaluating live Cmoniq runtime toggle state. */
export interface RuntimeToggleOptions {
  /** Target agentic IDE id; omit for IDE-agnostic checks. */
  readonly ide?: AgenticIde
  /** Tool key in `cmoniq-tools.json` or built-in adapter tool id. */
  readonly tool?: string
  /** Environment checked for `CMONIQ_DISABLED=1` and `CMONIQ_TOOLS_FILE`. */
  readonly env?: NodeJS.ProcessEnv
  /** Optional logger for one-time malformed-registry warnings. */
  readonly logger?: Logger
}

/** Clear the in-memory registry stat cache (primarily for tests). */
export function clearRuntimeToggleCache(): void {
  registryCache.clear()
}

/** Compute an inode + mtime + ctime + size stamp so atomic renames invalidate immediately. */
function registryStamp(path: string): string {
  try {
    const info = statSync(path)
    return `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`
  } catch {
    return MISSING_STAMP
  }
}

/** Read `cmoniq-tools.json` using an mtime-validated cache, failing open on parse errors. */
export function readCachedCmoniqToolsRegistry(
  env: NodeJS.ProcessEnv = process.env,
  logger?: Logger,
): CmoniqToolsRegistry {
  const path = cmoniqToolsPath(env)
  const stamp = registryStamp(path)
  const cached = registryCache.get(path)
  if (cached && cached.stamp === stamp) return cached.registry

  let registry: CmoniqToolsRegistry
  if (stamp === MISSING_STAMP) {
    registry = EMPTY_REGISTRY
  } else {
    try {
      registry = readCmoniqToolsRegistry(path)
    } catch (err) {
      logger?.warn("cmoniq-tools manifest unreadable during live toggle check", {
        path,
        error: err instanceof Error ? err.message : String(err),
      })
      registry = EMPTY_REGISTRY
    }
  }

  if (registryCache.size >= MAX_CACHED_PATHS && !registryCache.has(path)) {
    const oldest = registryCache.keys().next().value
    if (oldest !== undefined) registryCache.delete(oldest)
  }
  registryCache.set(path, { stamp, registry })
  return registry
}

/** Evaluate whether Cmoniq runtime hooks are enabled for the requested IDE and tool. */
export function isRuntimeToggleEnabled(options: RuntimeToggleOptions = {}): boolean {
  const env = options.env ?? process.env
  if (!isCmoniqToolEnabledForIde(EMPTY_REGISTRY, { env })) return false
  const registry = readCachedCmoniqToolsRegistry(env, options.logger)
  return isCmoniqToolEnabledForIde(registry, {
    ide: options.ide,
    tool: options.tool,
    env,
  })
}
