/**
 * The plugin in Claude Code.
 *
 * Claude Code loads a plugin folder of the user from `~/.claude/skills/<name>`. The folder
 * `~/.claude/plugins` holds its own records and caches and is never scanned for plugins
 * (code.claude.com/docs/en/plugins/loading). When the plugin is installed from a marketplace as
 * well, Claude Code loads that copy and leaves the slot out, so the hooks run once.
 */
import { existsSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { NO_REGISTRATION, type IdePluginDescription } from "./ide-plugin-description.js"
import { hookScript, PLUGIN_DESCRIPTION, PLUGIN_SLOT_VERSION, type HookScriptExtra } from "./slot-content.js"
import { homeDir, MARKETPLACE_NAME, PLUGIN_NAME, type SlotFile } from "./slot-layout.js"

const pluginArea = (env: NodeJS.ProcessEnv): string => join(homeDir(env), ".claude", "skills")
const slotRoot = (env: NodeJS.ProcessEnv): string => join(pluginArea(env), PLUGIN_NAME)

/** The folder Claude Code keeps the records, the caches and the marketplaces of its plugins in. */
export function claudeCodeRecordsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeDir(env), ".claude", "plugins")
}

/** The hook script hands the id of the session over to the commit gate. */
const SESSION_ENV: HookScriptExtra = {
  definition: `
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
`,
  call: "  writeSessionEnv(interfaceModule, payload)\n",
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
        Stop: [hook()],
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

/** The files of the slot of Claude Code. */
function listSlotFiles(modulePath: string, env: NodeJS.ProcessEnv): readonly SlotFile[] {
  const script = hookScript(pathToFileURL(modulePath).href, "createClaudeCodeAdapter", SESSION_ENV)
  return [
    claudeCodeManifest(),
    claudeCodeHooks(),
    { path: join("bin", "agentic-ide-hook.mjs"), content: script },
  ].map((file) => ({ path: join(slotRoot(env), file.path), content: file.content }))
}

/**
 * The cache root(s) Claude Code actually executes for this plugin.
 *
 * When the plugin is enabled via a Claude Code marketplace, Claude Code copies it into
 * `plugins/cache/<marketplace>/<plugin>/<version>/`, records `installPath` in
 * `plugins/installed_plugins.json`, and executes that cached copy instead of the slot folder.
 */
function claudeCodeCacheRoots(env: NodeJS.ProcessEnv): readonly string[] {
  const area = claudeCodeRecordsDir(env)
  const roots = new Set<string>()
  const registryPath = join(area, "installed_plugins.json")
  const pluginKey = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`
  if (existsSync(registryPath)) {
    try {
      const parsed = JSON.parse(readFileSync(registryPath, "utf8")) as {
        plugins?: Record<string, readonly { installPath?: unknown }[]>
      }
      const entries = parsed.plugins?.[pluginKey]
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (typeof entry?.installPath === "string" && entry.installPath.trim()) {
            roots.add(entry.installPath.trim())
          }
        }
      }
    } catch {
      // Unreadable installed_plugins.json: fall through to default cache folder check.
    }
  }
  const defaultCacheRoot = join(area, "cache", MARKETPLACE_NAME, PLUGIN_NAME, PLUGIN_SLOT_VERSION)
  if (roots.size === 0 && existsSync(defaultCacheRoot)) {
    roots.add(defaultCacheRoot)
  }
  return [...roots]
}

/**
 * The cached copies of the Claude Code plugin files that Claude Code actually executes.
 *
 * Returns an empty list when no Claude Code marketplace cache is installed on the machine.
 */
export function claudeCodeCachedPluginFiles(
  modulePath: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly SlotFile[] {
  const roots = claudeCodeCacheRoots(env)
  if (roots.length === 0) return []
  const slotPrefix = `${slotRoot(env)}${sep}`
  const slotFiles = listSlotFiles(modulePath, env)
  return roots.flatMap((cacheRoot) =>
    slotFiles.map((file) => ({
      path: join(cacheRoot, file.path.slice(slotPrefix.length)),
      content: file.content,
    })),
  )
}

/** What the plugin slot needs to know about Claude Code. */
export const CLAUDE_CODE_PLUGIN: IdePluginDescription = {
  pluginArea,
  slotRoot,
  // A tool that installs a skill creates the folder of the skills by itself; only Claude Code
  // creates the folder of its records.
  listEvidencePaths: (env) => [claudeCodeRecordsDir(env)],
  listSlotFiles,
  listExtraCopies: claudeCodeCachedPluginFiles,
  registration: NO_REGISTRATION,
  userSteps: [],
  activationStep: "type /reload-plugins",
}
