#!/usr/bin/env node
/**
 * The hook of the interface plugin for Antigravity.
 *
 * Every hook of `hooks.json` calls this script; Antigravity pipes the payload into stdin and
 * reads the answer on stdout. The script loads built-in adapter tools plus every tool
 * registered in `~/.config/cmoniq/cmoniq-tools.json` and runs them through `runHook`.
 *
 * Where `@cmoniq/cmoniq-ide-adapter` is looked for, first match wins:
 *
 * 1. the build in the checkout - so a change takes effect while the plugin is developed in place;
 * 2. the packed copy in the plugin - so an installed plugin needs nothing but Node.
 *
 * Plain JavaScript on purpose: it runs under the user's Node without a build step. Every failure
 * path fails open - no output on stdout, the reason on stderr and exit code 0 - because a missing
 * instruction is better than a broken session.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/** The folder of the package of the interface: the checkout the plugin is developed in. */
const PACKAGE_ROOT = join(pluginRoot, "..", "..")

const INTERFACE_CANDIDATES = [
  join(pluginRoot, "..", "..", "dist", "src", "index.js"),
  join(pluginRoot, "runtime", "node_modules", "@cmoniq", "cmoniq-ide-adapter", "dist", "src", "index.js"),
]

/** Load `@cmoniq/cmoniq-ide-adapter` from the first available location. */
async function loadInterfaceModule() {
  const path = INTERFACE_CANDIDATES.find((candidate) => existsSync(candidate))
  if (!path) {
    throw new Error(
      `ERROR: @cmoniq/cmoniq-ide-adapter is in none of the places this plugin looks for it:\n` +
        `  ${INTERFACE_CANDIDATES.join("\n  ")}\n` +
        `  The plugin cannot wire the interface without it.\n` +
        `  To build the interface in the checkout: cd ${PACKAGE_ROOT} && npm run build\n` +
        `  To pack the runtime into the plugin: cd ${PACKAGE_ROOT} && npm run pack:antigravity`,
    )
  }
  return import(pathToFileURL(path).href)
}

/** The payload of the hook: the text of stdin, parsed when it is JSON. */
function readPayload() {
  const raw = readFileSync(0, "utf8")
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** Normalize Windows UNC/drive WSL paths so Antigravity hooks enter the matching Linux workspace. */
function normalizeWorkspacePath(raw) {
  if (process.platform === "win32") return raw
  const unc = raw.match(/^(?:\\\\|\/\/)wsl(?:\.localhost|\$)[\\/][^\\/]+([\\/].*)?$/i)
  if (unc) return (unc[1] || "/").replaceAll("\\", "/")
  const drv = raw.match(/^([A-Za-z]):[\\/](.*)$/)
  if (drv) return `/mnt/${drv[1].toLowerCase()}/${drv[2].replaceAll("\\", "/")}`
  return raw
}

/** Switch the hook process into the session workspace before tools inspect process.cwd(). */
function enterWorkspace(payload) {
  if (!payload || typeof payload !== "object" || typeof payload.cwd !== "string" || !payload.cwd) return
  const target = normalizeWorkspacePath(payload.cwd)
  if (!existsSync(target)) return
  try {
    process.chdir(target)
  } catch {
    // Keep the inherited working directory if the workspace path cannot be entered.
  }
}

async function main() {
  const payload = readPayload()
  enterWorkspace(payload)
  const interfaceModule = await loadInterfaceModule()
  const tools = [
    interfaceModule.createLifecycleEventsTool(),
    ...(typeof interfaceModule.createTelemetryUsageTool === "function" ? [interfaceModule.createTelemetryUsageTool()] : []),
    interfaceModule.createAgentSettingsTool(),
    ...(await interfaceModule.loadRegisteredIdeTools()),
  ]
  const adapter = interfaceModule.createAntigravityAdapter()
  if (typeof interfaceModule.createHookToolHost === "function") {
    const toolHost = interfaceModule.createHookToolHost("antigravity", { fallbackDirectory: process.cwd() })
    for (const tool of tools) tool.attach?.(toolHost)
  }
  const idePid = typeof interfaceModule.resolveIdePid === "function" ? interfaceModule.resolveIdePid(adapter.ide) : undefined
  let wroteStdout = false
  const result = await interfaceModule.runHook({
    adapter,
    tools,
    payload,
    ...(idePid === undefined ? {} : { idePid }),
    commitAnswer: ({ stdout }) => {
      if (!stdout) return
      process.stdout.write(stdout)
      wroteStdout = true
      return "stdout-write"
    },
  })
  if (!wroteStdout && result.stdout) process.stdout.write(result.stdout)
}

try {
  await main()
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error)
  try {
    const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")
    const logDir = join(stateHome, "cmon-logging", "agentic-ide-hook")
    mkdirSync(logDir, { recursive: true, mode: 0o700 })
    appendFileSync(
      join(logDir, "hook-errors.log"),
      `${new Date().toISOString()} | ERROR | agentic-ide-hook | adapter=createAntigravityAdapter | ${detail.replace(/\s+/g, " ")}\n`,
      { encoding: "utf8", mode: 0o600 },
    )
  } catch {
    // Logging itself must never break fail-open.
  }
  // The session goes on without the instruction, but the reason is on stderr: a hook that
  // fails in silence leaves the developer with a session that never learns anything.
  process.stderr.write(
    `WARNING: the hook of the interface plugin could not answer - the session goes on without the instruction.\n` +
      `  ${detail}\n`,
  )
}
process.exitCode = 0
