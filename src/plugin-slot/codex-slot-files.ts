/**
 * Where the slot of Codex lies and what it holds.
 *
 * The slot is a marketplace with the plugin in it, so the folder carries the name of the scope.
 */
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { hookScript, PLUGIN_DESCRIPTION, PLUGIN_SLOT_VERSION } from "./slot-content.js"
import { homeDir, MARKETPLACE_NAME, PLUGIN_NAME, type SlotFile } from "./slot-layout.js"

/** The plugin reference Codex accepts in `codex plugin add` and `[hooks.state]` keys. */
export const CODEX_PLUGIN_REF = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`

/** The relative folder of the plugin inside the Codex marketplace slot. */
export const CODEX_PLUGIN_DIR = join("plugins", PLUGIN_NAME)

/** The folder of Codex in the home of the user. */
export function codexHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeDir(env), ".codex")
}

/** The path of the Codex configuration file (`~/.codex/config.toml`), read-only for the adapter. */
export function codexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(codexHomeDir(env), "config.toml")
}

/** The folder of the plugins of Codex: its cache (`cache/`) and, beside it, the slot. */
export function codexPluginArea(env: NodeJS.ProcessEnv = process.env): string {
  return join(codexHomeDir(env), "plugins")
}

/** The slot of Codex: the marketplace of the plugin. */
export function codexSlotRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(codexPluginArea(env), MARKETPLACE_NAME)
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

/** The files of the slot of Codex. */
export function listCodexSlotFiles(modulePath: string, env: NodeJS.ProcessEnv = process.env): readonly SlotFile[] {
  const script = hookScript(pathToFileURL(modulePath).href, "createCodexAdapter")
  return [
    codexMarketplace(),
    codexManifest(),
    codexHooks(),
    { path: join(CODEX_PLUGIN_DIR, "bin", "agentic-ide-hook.mjs"), content: script },
  ].map((file) => ({ path: join(codexSlotRoot(env), file.path), content: file.content }))
}
