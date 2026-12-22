/**
 * What the files of the plugin slots of all agentic IDEs share.
 *
 * The slot is written by the installer and names the build of the interface it wires, so that
 * the IDE loads the interface without a build step of its own. The scripts are plain JavaScript
 * on purpose: the IDE runs them with the Node of the machine.
 */
/** The version of the interface the slot names. */
export const PLUGIN_SLOT_VERSION = "0.1.0"

/** The description of the plugin of the interface, in the manifest of the IDE. */
export const PLUGIN_DESCRIPTION =
  "The agentic IDE adapter interface: the tools registered in cmoniq-tools.json answer the events of the session through it."

/** What the hook script of one IDE does besides running the tools. */
export interface HookScriptExtra {
  /** The code the script defines. */
  readonly definition: string
  /** The line the script runs before the tools. */
  readonly call: string
}

/** The hook script runs the tools and does nothing else. */
const NO_EXTRA: HookScriptExtra = { definition: "", call: "" }

/**
 * The script that every hook of a slot calls.
 *
 * The IDE pipes the payload into stdin and reads the answer on stdout. The script loads the
 * built-in tools of the interface plus every tool registered in cmoniq-tools.json and runs them
 * through the runner of the interface.
 */
export function hookScript(moduleUrl: string, adapterFactory: string, extra: HookScriptExtra = NO_EXTRA): string {
  return `#!/usr/bin/env node
/**
 * The hook of the plugin slot of the agentic IDE adapter interface.
 *
 * Written by @cmoniq/cmoniq-ide-adapter - it names the build of the interface it wires.
 * Every failure path fails open - no output and exit code 0 - because a missing instruction
 * is better than a broken session.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const INTERFACE = "${moduleUrl}"
${extra.definition}
/** Persist hook failures so broken slots never fail silently when the IDE discards stderr. */
function recordHookFailure(error) {
  const detail = error instanceof Error ? error.message : String(error)
  try {
    const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")
    const logDir = join(stateHome, "cmon-logging", "agentic-ide-hook")
    mkdirSync(logDir, { recursive: true, mode: 0o700 })
    appendFileSync(
      join(logDir, "hook-errors.log"),
      \`\${new Date().toISOString()} | ERROR | agentic-ide-hook | adapter=${adapterFactory} module=\${INTERFACE} | \${detail.replace(/\\s+/g, " ")}\\n\`,
      { encoding: "utf8", mode: 0o600 },
    )
  } catch {
    // Logging itself must never break fail-open.
  }
  process.stderr.write(
    \`WARNING: the hook of the interface plugin could not answer - the session goes on without the instruction.\\n  \${detail}\\n\`,
  )
}
/** Load the build of the interface the slot names. */
async function loadInterfaceModule() {
  return import(INTERFACE)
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

/** Normalize Windows/WSL UNC paths to POSIX before entering the session workspace. */
function normalizeWorkspacePath(raw) {
  if (process.platform === "win32") return raw
  const unc = raw.match(/^(?:\\\\\\\\|\\/\\/)wsl(?:\\.localhost|\\$)[\\\\/][^\\\\/]+([\\\\/].*)?$/i)
  if (unc) return (unc[1] || "/").replaceAll("\\\\", "/")
  const drv = raw.match(/^([A-Za-z]):[\\\\/](.*)$/)
  if (drv) return \`/mnt/\${drv[1].toLowerCase()}/\${drv[2].replaceAll("\\\\", "/")}\`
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
${extra.call}  const tools = [
    interfaceModule.createLifecycleEventsTool(),
    interfaceModule.createAgentSettingsTool(),
    ...(await interfaceModule.loadRegisteredIdeTools()),
  ]
  const adapter = interfaceModule.${adapterFactory}()
  const idePid = interfaceModule.resolveIdePid(adapter.ide)
  const result = await interfaceModule.runHook({
    adapter,
    tools,
    payload,
    ...(idePid === undefined ? {} : { idePid }),
  })
  if (result.stdout) process.stdout.write(result.stdout)
}

try {
  await main()
} catch (error) {
  recordHookFailure(error)
}
process.exitCode = 0
`
}
