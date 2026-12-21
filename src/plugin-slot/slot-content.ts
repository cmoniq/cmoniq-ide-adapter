/**
 * The content of the files of a plugin slot.
 *
 * The slot is written by the installer and names the build of the interface it wires, so that
 * the IDE loads the interface without a build step of its own. The scripts are plain JavaScript
 * on purpose: the IDE runs them with the Node of the machine.
 */
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AgenticIde } from "../events.js"
import {
  CODEX_PLUGIN_DIR,
  MARKETPLACE_NAME,
  PLUGIN_NAME,
  pluginSlotRoot,
  type IdePluginSlot,
  type SlotFile,
} from "./slot-layout.js"
import { openCodePluginFile, openCodeTuiFile } from "./opencode-slot-files.js"

/** The version of the interface the slot names. */
export const PLUGIN_SLOT_VERSION = "0.1.0"

/** The description of the plugin of the interface, in the manifest of the IDE. */
const PLUGIN_DESCRIPTION =
  "The agentic IDE adapter interface: the tools registered in cmoniq-tools.json answer the events of the session through it."

/**
 * The script of the hook of Claude Code, Antigravity and Codex.
 *
 * Every hook of the slot calls this script; the IDE pipes the payload into stdin and reads the
 * answer on stdout. The script loads the built-in tools of the interface plus every tool
 * registered in cmoniq-tools.json and runs them through the runner of the interface.
 */
function hookScript(moduleUrl: string, adapterFactory: string, withSessionEnv: boolean): string {
  const sessionEnv = withSessionEnv
    ? `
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
`
    : ""
  const callSessionEnv = withSessionEnv ? "  writeSessionEnv(interfaceModule, payload)\n" : ""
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
${sessionEnv}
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
${callSessionEnv}  const tools = [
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

/** The manifest of the plugin, in the folder Claude Code keeps it in. */
function claudeCodeManifest(): SlotFile {
  const content = `${JSON.stringify(
    {
      name: PLUGIN_NAME,
      version: PLUGIN_SLOT_VERSION,
      description: PLUGIN_DESCRIPTION,
      author: { name: "cmoniq" },
      keywords: ["agentic-ide", "interface", "hooks", "claude-code"],
    },
    null,
    2,
  )}\n`
  return { path: join(".claude-plugin", "plugin.json"), content }
}

/** The manifest of the plugin, in the root of the folder of Antigravity. */
function antigravityManifest(): SlotFile {
  const content = `${JSON.stringify(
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
  return { path: "plugin.json", content }
}

/** The hooks of the plugin of Claude Code: every hook calls the script of the slot. */
function claudeCodeHooks(): SlotFile {
  const command = 'node "${CLAUDE_PLUGIN_ROOT}/bin/agentic-ide-hook.mjs"'
  const hook = (matcher?: string) => ({
    ...(matcher ? { matcher } : {}),
    hooks: [{ type: "command", command, timeout: 10 }],
  })
  const content = `${JSON.stringify(
    {
      description: PLUGIN_DESCRIPTION,
      hooks: {
        SessionStart: [hook()],
        UserPromptSubmit: [hook()],
        PreToolUse: [hook("*")],
        PostToolUse: [hook("*")],
        PreCompact: [hook()],
        SessionEnd: [hook()],
        PostCompact: [hook()],
        PostModelSwitch: [hook()],
        PostToolUseFailure: [hook("*")],
        StopFailure: [hook()],
        SubagentStart: [hook()],
        SubagentStop: [hook()],
      },
    },
    null,
    2,
  )}\n`
  return { path: join("hooks", "hooks.json"), content }
}

/**
 * The hooks of the plugin of Antigravity: every hook calls the script of the slot.
 *
 * Antigravity uses flat handler lists for session/invocation/stop hooks and grouped
 * `{ matcher, hooks }` entries only for tool hooks (`PreToolUse`, `PostToolUse`).
 */
function antigravityHooks(): SlotFile {
  const handler = { type: "command", command: "node ./scripts/agentic-ide-hook.mjs", timeout: 10 }
  const grouped = (matcher: string) => ({ matcher, hooks: [handler] })
  const content = `${JSON.stringify(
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
  return { path: "hooks.json", content }
}

/** The marketplace of the slot of Codex: it lists the plugin of the interface. */
function codexMarketplace(): SlotFile {
  const content = `${JSON.stringify(
    {
      name: MARKETPLACE_NAME,
      interface: { displayName: "Agentic IDE Adapter Interface" },
      plugins: [
        {
          name: PLUGIN_NAME,
          source: { source: "local", path: `./${CODEX_PLUGIN_DIR}` },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "Developer Tools",
        },
      ],
    },
    null,
    2,
  )}\n`
  return { path: join(".agents", "plugins", "marketplace.json"), content }
}

/** The manifest of the plugin, in the folder Codex keeps it in. */
function codexManifest(): SlotFile {
  const content = `${JSON.stringify(
    {
      name: PLUGIN_NAME,
      version: PLUGIN_SLOT_VERSION,
      description: PLUGIN_DESCRIPTION,
      author: { name: "cmoniq" },
    },
    null,
    2,
  )}\n`
  return { path: join(CODEX_PLUGIN_DIR, ".codex-plugin", "plugin.json"), content }
}

/** The most seconds Codex gives a SessionEnd hook: a longer timeout is cut down with a warning. */
const CODEX_SESSION_END_TIMEOUT = 3

/** The most seconds Codex gives an Interrupt hook: a longer timeout is cut down with a warning. */
const CODEX_INTERRUPT_TIMEOUT = 3

/**
 * The hooks of the plugin of Codex: every hook the adapter reads calls the script of the slot.
 *
 * The model requests are left out - they fire for every call of the model and carry no event of
 * the interface. The tool hooks need no matcher: without one, Codex calls them for every tool.
 *
 * Every hook names itself in its status message: Codex shows that text while the hook runs, so a
 * hook that waits is told apart from a hook that hangs.
 */
function codexHooks(): SlotFile {
  const command = 'node "${PLUGIN_ROOT}/bin/agentic-ide-hook.mjs"'
  const hook = (statusMessage: string, timeout: number) => [
    { hooks: [{ type: "command", command, timeout, statusMessage }] },
  ]
  const content = `${JSON.stringify(
    {
      hooks: {
        SessionStart: hook("Session start", 10),
        UserPromptSubmit: hook("Prompt submitted", 10),
        PreToolUse: hook("Before tool use", 10),
        PostToolUse: hook("After tool use", 10),
        PreCompact: hook("Before compaction", 10),
        PostCompact: hook("After compaction", 10),
        SessionEnd: hook("Session end", CODEX_SESSION_END_TIMEOUT),
        PermissionRequest: hook("Permission request", 10),
        Stop: hook("Turn end", 10),
        Interrupt: hook("Turn interrupted", CODEX_INTERRUPT_TIMEOUT),
        SubagentStart: hook("Subagent start", 10),
        SubagentStop: hook("Subagent stop", 10),
      },
    },
    null,
    2,
  )}\n`
  return { path: join(CODEX_PLUGIN_DIR, "hooks", "hooks.json"), content }
}

/**
 * The slot of an agentic IDE: the files the installer writes into it.
 *
 * The build of the interface is named by its path, so the slot works the same in a checkout and
 * in an installation from npm. The switch has a case per IDE and no default: an IDE that joins
 * AGENTIC_IDES without a slot of its own fails the typecheck, instead of receiving the plugin of
 * another IDE.
 */
export function idePluginSlot(
  ide: AgenticIde,
  modulePath: string,
  env: NodeJS.ProcessEnv = process.env,
): IdePluginSlot {
  const root = pluginSlotRoot(ide, env)
  const moduleUrl = pathToFileURL(modulePath).href
  const underRoot = (files: readonly SlotFile[]): SlotFile[] =>
    files.map((file) => ({ path: join(root, file.path), content: file.content }))
  switch (ide) {
    case "opencode": {
      const file = openCodePluginFile(moduleUrl)
      const markUrl = pathToFileURL(join(dirname(modulePath), "programs", "opencode-tui-mark.js")).href
      const tui = openCodeTuiFile(markUrl)
      return {
        ide,
        root,
        files: [
          { path: root, content: file.content },
          { path: join(dirname(root), tui.path), content: tui.content },
        ],
      }
    }
    case "claude-code":
      return {
        ide,
        root,
        files: underRoot([
          claudeCodeManifest(),
          claudeCodeHooks(),
          {
            path: join("bin", "agentic-ide-hook.mjs"),
            content: hookScript(moduleUrl, "createClaudeCodeAdapter", true),
          },
        ]),
      }
    case "antigravity":
      return {
        ide,
        root,
        files: underRoot([
          antigravityManifest(),
          antigravityHooks(),
          {
            path: join("scripts", "agentic-ide-hook.mjs"),
            content: hookScript(moduleUrl, "createAntigravityAdapter", false),
          },
        ]),
      }
    case "codex":
      return {
        ide,
        root,
        files: underRoot([
          codexMarketplace(),
          codexManifest(),
          codexHooks(),
          {
            path: join(CODEX_PLUGIN_DIR, "bin", "agentic-ide-hook.mjs"),
            content: hookScript(moduleUrl, "createCodexAdapter", false),
          },
        ]),
      }
  }
}
