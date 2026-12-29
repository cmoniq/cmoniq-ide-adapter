/** The plugin in Antigravity: a folder with a manifest and the hooks of the plugin in it. */
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { antigravityWindowsBridgeFiles } from "./antigravity-windows-bridge.js"
import { NO_REGISTRATION, type IdePluginDescription } from "./ide-plugin-description.js"
import { hookScript, PLUGIN_DESCRIPTION, PLUGIN_SLOT_VERSION } from "./slot-content.js"
import { homeDir, PLUGIN_NAME, type SlotFile } from "./slot-layout.js"

const pluginArea = (env: NodeJS.ProcessEnv): string => join(homeDir(env), ".gemini", "config", "plugins")
const slotRoot = (env: NodeJS.ProcessEnv): string => join(pluginArea(env), PLUGIN_NAME)

/** Folders Antigravity creates on first run before any plugin is installed. */
const ANTIGRAVITY_HOME_SUBDIRS = ["antigravity-cli", "antigravity", "antigravity-ide"] as const

const evidencePaths = (env: NodeJS.ProcessEnv): readonly string[] => [
  pluginArea(env),
  ...ANTIGRAVITY_HOME_SUBDIRS.map((sub) => join(homeDir(env), ".gemini", sub)),
]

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

/** What the plugin slot needs to know about Antigravity. */
export const ANTIGRAVITY_PLUGIN: IdePluginDescription = {
  pluginArea,
  slotRoot,
  listEvidencePaths: evidencePaths,
  listSlotFiles: (modulePath, env) => {
    const script = hookScript(pathToFileURL(modulePath).href, "createAntigravityAdapter")
    return [
      antigravityManifest(),
      antigravityHooks(),
      { path: join("scripts", "agentic-ide-hook.mjs"), content: script },
    ].map((file) => ({ path: join(slotRoot(env), file.path), content: file.content }))
  },
  listExtraCopies: (_modulePath, env) => antigravityWindowsBridgeFiles(env),
  registration: NO_REGISTRATION,
  userSteps: [],
  activationStep: "start a new conversation",
}
