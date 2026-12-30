#!/usr/bin/env node
/**
 * The hook of the interface plugin for Claude Code.
 *
 * Every hook of `hooks/hooks.json` calls this script; Claude Code pipes the payload into stdin.
 * The script loads built-in adapter tools plus every tool registered in
 * `~/.config/cmoniq/cmoniq-tools.json` and runs them through `runHook`.
 *
 * Where `@cmoniq/cmoniq-ide-adapter` is looked for, first match wins:
 *
 * 1. the build in the checkout - so a change takes effect while the plugin is developed in place;
 * 2. the packed copy in the plugin - so an installed plugin needs nothing but Node;
 * 3. the copy npm installed beside a Cmoniq command on the PATH - a marketplace delivers this folder without
 *    a build, so the plugin of a marketplace runs on what `npm install` of the tool brought.
 *
 * Plain JavaScript on purpose: it runs under the user's Node without a build step. Every failure
 * path fails open - no output on stdout, the reason on stderr and exit code 0 - because a missing
 * instruction is better than a broken session.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/** The folder of the package of the interface: the checkout the plugin is developed in. */
const PACKAGE_ROOT = join(pluginRoot, "..", "..")

const INTERFACE_CANDIDATES = [
  join(pluginRoot, "..", "..", "dist", "src", "index.js"),
  join(pluginRoot, "runtime", "node_modules", "@cmoniq", "cmoniq-ide-adapter", "dist", "src", "index.js"),
]

/** What a developer runs who has the plugin, but no tool that answers through it. */
const SETUP_COMMAND = "npm install -g @cmoniq/cmoniq-rizzstructions && rizzstructions init --yes"

/** The refusal of a plugin that finds no interface: nothing of Cmoniq runs in the session. */
class InterfaceMissingError extends Error {}

/** The commands whose package brings the interface along. */
const COMMANDS_WITH_INTERFACE = ["rizzstructions", "rattorney"]

/** The interface in the `node_modules` of an installed command or of a folder above it. */
function interfaceBesideInstalledCommand() {
  const commands = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(isAbsolute)
    .flatMap((folder) => COMMANDS_WITH_INTERFACE.map((name) => join(folder, name)))
    .filter((command) => existsSync(command))
  for (const command of commands) {
    for (let folder = dirname(realpathSync(command)); folder !== dirname(folder); folder = dirname(folder)) {
      const candidate = join(folder, "node_modules", "@cmoniq", "cmoniq-ide-adapter", "dist", "src", "index.js")
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/** Load `@cmoniq/cmoniq-ide-adapter` from the first available location. */
async function loadInterfaceModule() {
  const path = INTERFACE_CANDIDATES.find((candidate) => existsSync(candidate)) ?? interfaceBesideInstalledCommand()
  if (!path) {
    throw new InterfaceMissingError(
      `ERROR: @cmoniq/cmoniq-ide-adapter is in none of the places this plugin looks for it:\n` +
        `  ${INTERFACE_CANDIDATES.join("\n  ")}\n` +
        `  ${join("node_modules", "@cmoniq", "cmoniq-ide-adapter")} beside an installed ${COMMANDS_WITH_INTERFACE.join(" or ")}\n` +
        `  The plugin cannot wire the interface without it.\n` +
        `  To install a tool that brings it: ${SETUP_COMMAND}\n` +
        `  To build the interface in the checkout: cd ${PACKAGE_ROOT} && npm run build\n` +
        `  To pack the runtime into the plugin: cd ${PACKAGE_ROOT} && npm run pack:claude-code`,
    )
  }
  return import(pathToFileURL(path).href)
}

/** The payload of the hook: the raw text when it is no JSON, so the runner can report it. */
function readPayload() {
  const raw = readFileSync(0, "utf8")
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/**
 * The session of Claude Code names itself to the commit gate.
 *
 * The hand-off lives in the program of the interface, not in a tool: it belongs to the
 * program of Claude Code, which knows the session id of every hook.
 */
function writeSessionEnv(interfaceModule, payload) {
  try {
    if (!payload || payload.hook_event_name !== "SessionStart") return
    const envFile = process.env[interfaceModule.CLAUDE_ENV_FILE]
    if (!payload.session_id || !envFile) return
    interfaceModule.writeSessionEnv(payload.session_id, envFile)
  } catch {
    // A session that cannot name itself keeps the old behaviour.
  }
}

/** Switch the hook process into the session workspace before tools inspect process.cwd(). */
function enterWorkspace(payload) {
  if (!payload || typeof payload !== "object" || typeof payload.cwd !== "string" || !payload.cwd) return
  if (!existsSync(payload.cwd)) return
  try {
    process.chdir(payload.cwd)
  } catch {
    // Keep the inherited working directory if the workspace path cannot be entered.
  }
}

async function main(payload) {
  enterWorkspace(payload)
  const interfaceModule = await loadInterfaceModule()
  writeSessionEnv(interfaceModule, payload)
  const tools = [
    interfaceModule.createLifecycleEventsTool(),
    ...(typeof interfaceModule.createTelemetryUsageTool === "function" ? [interfaceModule.createTelemetryUsageTool()] : []),
    interfaceModule.createAgentSettingsTool(),
    ...(await interfaceModule.loadRegisteredIdeTools()),
  ]
  const adapter = interfaceModule.createClaudeCodeAdapter()
  if (typeof interfaceModule.createHookToolHost === "function") {
    const toolHost = interfaceModule.createHookToolHost("claude-code", { fallbackDirectory: process.cwd() })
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

const payload = readPayload()
try {
  await main(payload)
} catch (error) {
  // Claude Code hides the stderr of a hook that exits with 0, so an installed plugin that does
  // nothing would look healthy. The start of the session is the one place that says so.
  if (error instanceof InterfaceMissingError && payload?.hook_event_name === "SessionStart") {
    process.stdout.write(
      JSON.stringify({ systemMessage: `The plugin cmoniq-ide-adapter does nothing yet. Set it up: ${SETUP_COMMAND}` }),
    )
  }
  const detail = error instanceof Error ? error.message : String(error)
  try {
    const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")
    const logDir = join(stateHome, "cmon-logging", "agentic-ide-hook")
    mkdirSync(logDir, { recursive: true, mode: 0o700 })
    appendFileSync(
      join(logDir, "hook-errors.log"),
      `${new Date().toISOString()} | ERROR | agentic-ide-hook | adapter=createClaudeCodeAdapter | ${detail.replace(/\s+/g, " ")}\n`,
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
