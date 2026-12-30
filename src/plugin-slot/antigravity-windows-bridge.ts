/**
 * Windows Antigravity bridge files generated from WSL.
 *
 * When Antigravity runs natively on Windows against a WSL workspace, Windows reads
 * `%USERPROFILE%\.gemini\config\plugins\cmoniq-ide-adapter\{plugin.json,hooks.json}` while the
 * hook script and `cmoniq-tools.json` live inside WSL. Mirroring a thin `wsl.exe` wrapper into
 * the Windows plugin directory keeps both sides in sync through `installIdePlugin` and `wotter`.
 */
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { normalizeWslPath } from "../adapters/wsl-paths.js"
import { PLUGIN_SLOT_VERSION } from "./slot-content.js"
import { PLUGIN_NAME, type SlotFile } from "./slot-layout.js"

const PLUGIN_DESCRIPTION =
  "The agentic IDE adapter interface: the tools registered in cmoniq-tools.json answer the events of the session through it."

const WSL_CMD_EXE = "/mnt/c/Windows/System32/cmd.exe"

/**
 * Resolve the Windows `.gemini/config` directory as a WSL path, or `null` when not running
 * under WSL (or when Windows Antigravity is not installed).
 *
 * Strictly gated on `env.ANTIGRAVITY_WINDOWS_CONFIG_DIR` or `env.WSL_DISTRO_NAME` so isolated
 * unit tests with synthetic `env` never touch the host Windows filesystem.
 */
export function detectWindowsAntigravityConfigDir(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (env.ANTIGRAVITY_WINDOWS_CONFIG_DIR !== undefined) {
    const explicit = env.ANTIGRAVITY_WINDOWS_CONFIG_DIR.trim()
    return explicit && existsSync(explicit) ? explicit : null
  }
  const distro = env.WSL_DISTRO_NAME?.trim()
  if (process.platform !== "linux" || !distro) return null

  const cmdExe = existsSync(WSL_CMD_EXE) ? WSL_CMD_EXE : "cmd.exe"
  try {
    // connection: outside — the command line of Windows
    const rawHome = execFileSync(cmdExe, ["/c", "echo", "%USERPROFILE%"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim()
    if (!rawHome || rawHome === "%USERPROFILE%") return null
    const wslWinHome = normalizeWslPath(rawHome, "linux")
    const configDir = join(wslWinHome, ".gemini", "config")
    return existsSync(configDir) ? configDir : null
  } catch {
    return null
  }
}

/** Build the `wsl.exe` hook command that delegates to the WSL Antigravity plugin slot. */
export function antigravityWslHookCommand(distro: string): string {
  const bashScript =
    "export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}; " +
    "export DBUS_SESSION_BUS_ADDRESS=${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}; " +
    "export PATH=$HOME/.local/bin:$PATH; " +
    "for d in $HOME/.nvm/versions/node/*/bin; do [ -d $d ] && PATH=$d:$PATH; done; " +
    `exec node $HOME/.gemini/config/plugins/${PLUGIN_NAME}/scripts/agentic-ide-hook.mjs`
  return `wsl.exe -d ${distro} -e bash -lc "${bashScript}"`
}

/**
 * The Windows bridge files for Antigravity (`plugin.json` and `hooks.json`).
 *
 * Returns an empty list outside WSL or when Windows `.gemini/config` does not exist.
 */
export function antigravityWindowsBridgeFiles(
  env: NodeJS.ProcessEnv = process.env,
): readonly SlotFile[] {
  const winConfigDir = detectWindowsAntigravityConfigDir(env)
  if (!winConfigDir) return []

  const distro = env.WSL_DISTRO_NAME?.trim() || "Ubuntu"
  const pluginRoot = join(winConfigDir, "plugins", PLUGIN_NAME)
  const manifest = `${JSON.stringify(
    {
      name: PLUGIN_NAME,
      displayName: "Agentic IDE Adapter Interface",
      version: PLUGIN_SLOT_VERSION,
      description: PLUGIN_DESCRIPTION,
      author: "cmoniq",
      keywords: ["agentic-ide", "interface", "hooks", "antigravity"],
    },
    null,
    2,
  )}\n`

  const handler = {
    type: "command",
    command: antigravityWslHookCommand(distro),
    timeout: 15,
  }
  const grouped = (matcher: string) => ({ matcher, hooks: [handler] })
  const hooks = `${JSON.stringify(
    {
      [PLUGIN_NAME]: {
        enabled: true,
        SessionStart: [handler],
        PreInvocation: [handler],
        PostInvocation: [handler],
        PreToolUse: [grouped("*")],
        PostToolUse: [grouped("*")],
        Stop: [handler],
      },
    },
    null,
    2,
  )}\n`

  return [
    { path: join(pluginRoot, "plugin.json"), content: manifest },
    { path: join(pluginRoot, "hooks.json"), content: hooks },
  ]
}
