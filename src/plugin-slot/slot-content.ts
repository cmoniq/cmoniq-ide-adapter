/**
 * What the files of the plugin slots of all agentic IDEs share.
 *
 * The slot is written by the installer and names the build of the interface it wires, so that
 * the IDE loads the interface without a build step of its own. The scripts are plain JavaScript
 * on purpose: the IDE runs them with the Node of the machine.
 */
import {
  DEFAULT_HOOK_DAEMON_CLIENT_TIMEOUT_MS,
  FORWARDED_ENV_KEYS,
  HOOK_DAEMON_ENV,
  HOOK_DAEMON_PROTOCOL_VERSION,
} from "../hook-daemon/protocol.js"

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
 * The IDE pipes the payload into stdin and reads the answer on stdout. On POSIX systems, the
 * script first tries a warm local Unix-socket hook daemon (zero heavy ESM imports on warm hits)
 * and transparently falls back to direct cold execution — spawning the detached daemon lazily
 * in the background — if the daemon is absent, stale, or disabled (`CMONIQ_HOOK_DAEMON=off`).
 */
export function hookScript(moduleUrl: string, adapterFactory: string, extra: HookScriptExtra = NO_EXTRA): string {
  const envKeysJson = JSON.stringify(FORWARDED_ENV_KEYS)
  return `#!/usr/bin/env node
/**
 * The hook of the plugin slot of the agentic IDE adapter interface.
 *
 * Written by @cmoniq/cmoniq-ide-adapter - it names the build of the interface it wires.
 * Every failure path fails open - no output and exit code 0 - because a missing instruction
 * is better than a broken session.
 */
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from "node:fs"
import { createConnection } from "node:net"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const INTERFACE = "${moduleUrl}"
const ADAPTER_FACTORY = "${adapterFactory}"
const DAEMON_PROTOCOL = ${HOOK_DAEMON_PROTOCOL_VERSION}
const DAEMON_TIMEOUT_MS = ${DEFAULT_HOOK_DAEMON_CLIENT_TIMEOUT_MS}
const FORWARDED_KEYS = ${envKeysJson}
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

async function loadInterfaceModule() {
  return import(INTERFACE)
}

function readPayload() {
  const raw = readFileSync(0, "utf8")
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function normalizeWorkspacePath(raw) {
  if (process.platform === "win32") return raw
  const unc = raw.match(/^(?:\\\\\\\\|\\/\\/)wsl(?:\\.localhost|\\$)[\\\\/][^\\\\/]+([\\\\/].*)?$/i)
  if (unc) return (unc[1] || "/").replaceAll("\\\\", "/")
  const drv = raw.match(/^([A-Za-z]):[\\\\/](.*)$/)
  if (drv) return \`/mnt/\${drv[1].toLowerCase()}/\${drv[2].replaceAll("\\\\", "/")}\`
  return raw
}

function resolveWorkspaceDir(payload) {
  if (!payload || typeof payload !== "object" || typeof payload.cwd !== "string" || !payload.cwd) {
    return process.cwd()
  }
  const target = normalizeWorkspacePath(payload.cwd)
  return existsSync(target) ? target : process.cwd()
}

function resolveDaemonSocketPath() {
  const home = process.env.HOME?.trim() || homedir()
  const stateDir = process.env.XDG_STATE_HOME?.trim() || join(home, ".local", "state")
  const configDir = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config")
  const toolsScope = process.env.CMONIQ_TOOLS_FILE?.trim() || configDir
  const digest = createHash("sha256")
    .update([stateDir, toolsScope, ADAPTER_FACTORY, INTERFACE].join("\\0"))
    .digest("hex")
    .slice(0, 12)
  const preferred = join(stateDir, "ide-adapter", \`hd-\${digest}.sock\`)
  if (Buffer.byteLength(preferred, "utf8") <= 96) return preferred
  const uid = process.getuid?.() ?? 0
  return join(tmpdir(), \`cmon-hd-\${uid}-\${digest}.sock\`)
}

function pickForwardedEnv() {
  const picked = {}
  for (const key of FORWARDED_KEYS) {
    if (process.env[key] !== undefined) picked[key] = process.env[key]
  }
  return picked
}

function queryWarmDaemon(socketPath, req) {
  return new Promise((resolve) => {
    let settled = false
    let buf = ""
    const finish = (outcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      resolve(outcome)
    }
    const sock = createConnection(socketPath)
    const timer = setTimeout(() => finish({ status: "unavailable", code: "ETIMEDOUT" }), DAEMON_TIMEOUT_MS)
    sock.on("connect", () => sock.write(\`\${JSON.stringify(req)}\\n\`))
    sock.on("data", (chunk) => {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const nl = buf.indexOf("\\n")
      if (nl < 0) return
      try {
        const parsed = JSON.parse(buf.slice(0, nl).trim())
        if (parsed.stale) finish({ status: "stale" })
        else if (parsed.ok) finish({ status: "answered", stdout: typeof parsed.stdout === "string" ? parsed.stdout : "" })
        else finish({ status: "unavailable" })
      } catch {
        finish({ status: "unavailable" })
      }
    })
    sock.on("error", (err) => finish({ status: "unavailable", code: err.code }))
    sock.on("end", () => finish({ status: "unavailable" }))
  })
}

function isLiveDaemonLock(socketPath) {
  const lockPath = \`\${socketPath}.lock\`
  try {
    const info = statSync(lockPath)
    const pidText = readFileSync(lockPath, "utf8").trim().split(/\\s+/)[0] || ""
    if (/^\\d+$/.test(pidText)) {
      const pid = Number(pidText)
      try {
        process.kill(pid, 0)
      } catch (err) {
        if (!err || err.code !== "EPERM") return false
      }
      if (process.platform === "linux") {
        try {
          if (/^State:\\s*Z\\b/m.test(readFileSync(\`/proc/\${pid}/status\`, "utf8"))) return false
        } catch {
          // Ignore if /proc is unavailable.
        }
      }
      return true
    }
    return Date.now() - info.mtimeMs < 2000
  } catch {
    return false
  }
}

function tryAcquireSpawnGate(socketPath) {
  const gatePath = \`\${socketPath}.spawning\`
  try {
    mkdirSync(dirname(gatePath), { recursive: true, mode: 0o700 })
  } catch {
    return false
  }
  for (let i = 0; i < 2; i += 1) {
    try {
      const fd = openSync(gatePath, "wx", 0o600)
      closeSync(fd)
      return true
    } catch (err) {
      if (!err || err.code !== "EEXIST") return false
      try {
        if (Date.now() - statSync(gatePath).mtimeMs < 5000) return false
        unlinkSync(gatePath)
      } catch {
        return false
      }
    }
  }
  return false
}

function spawnWarmDaemon(socketPath) {
  try {
    if (isLiveDaemonLock(socketPath)) return
    const modulePath = fileURLToPath(INTERFACE)
    const daemonScript = fileURLToPath(new URL("./hook-daemon/cli-daemon.js", INTERFACE))
    if (!existsSync(modulePath) || !existsSync(daemonScript)) return
    if (!tryAcquireSpawnGate(socketPath)) return
    // Run the detached daemon in tmpdir() so it never pins a session worktree's cwd open.
    const child = spawn(
      process.execPath,
      [daemonScript, "--socket", socketPath, "--module", modulePath, "--adapter", ADAPTER_FACTORY],
      { cwd: tmpdir(), detached: true, stdio: "ignore", env: process.env },
    )
    child.unref()
  } catch {
    // Best-effort warmup; never break the hook.
  }
}

async function runCold(payload, workspaceDir) {
  if (workspaceDir && workspaceDir !== process.cwd() && existsSync(workspaceDir)) {
    try { process.chdir(workspaceDir) } catch { /* keep cwd */ }
  }
  const interfaceModule = await loadInterfaceModule()
${extra.call}  const tools = [
    interfaceModule.createLifecycleEventsTool(),
    interfaceModule.createTelemetryUsageTool(),
    interfaceModule.createAgentSettingsTool(),
    ...(await interfaceModule.loadRegisteredIdeTools()),
  ]
  const adapter = interfaceModule.${adapterFactory}()
  if (typeof interfaceModule.createHookToolHost === "function") {
    const toolHost = interfaceModule.createHookToolHost(adapter.ide, { fallbackDirectory: workspaceDir })
    for (const tool of tools) tool.attach?.(toolHost)
  }
  const idePid = interfaceModule.resolveIdePid(adapter.ide)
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

async function main() {
  const payload = readPayload()
  const workspaceDir = resolveWorkspaceDir(payload)
  const daemonEnabled =
    process.platform !== "win32" && process.env.${HOOK_DAEMON_ENV}?.trim().toLowerCase() !== "off"

  if (daemonEnabled) {
    const socketPath = resolveDaemonSocketPath()
    const outcome = await queryWarmDaemon(socketPath, {
      protocol: DAEMON_PROTOCOL,
      adapterFactory: ADAPTER_FACTORY,
      moduleUrl: INTERFACE,
      payload,
      cwd: workspaceDir,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: pickForwardedEnv(),
    })
    if (outcome.status === "answered") {
      if (outcome.stdout) process.stdout.write(outcome.stdout)
      return
    }
    if (outcome.code === "ECONNREFUSED" && !isLiveDaemonLock(socketPath)) {
      try { unlinkSync(socketPath) } catch { /* ignore */ }
    }
    await runCold(payload, workspaceDir)
    if (outcome.code !== "ETIMEDOUT" || !isLiveDaemonLock(socketPath)) {
      spawnWarmDaemon(socketPath)
    }
    return
  }

  await runCold(payload, workspaceDir)
}

try {
  await main()
} catch (error) {
  recordHookFailure(error)
}
process.exitCode = 0
`
}
