/**
 * The plugin in OpenCode.
 *
 * OpenCode discovers one file per plugin in the `plugins` folder of its configuration, so the
 * slot is a file and not a folder.
 */
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { xdgConfigHome } from "@cmoniq/cmoniq-config"
import { NO_EXTRA_COPIES, NO_REGISTRATION, type IdePluginDescription } from "./ide-plugin-description.js"
import { openCodePluginFile, openCodeTuiFile } from "./opencode-slot-files.js"
import { PLUGIN_NAME } from "./slot-layout.js"

/** The configuration folder of OpenCode. */
export function opencodeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.OPENCODE_CONFIG_DIR?.trim()
  if (explicit) return explicit
  return join(xdgConfigHome(env), "opencode")
}

const pluginArea = (env: NodeJS.ProcessEnv): string => join(opencodeConfigDir(env), "plugins")
const slotRoot = (env: NodeJS.ProcessEnv): string => join(pluginArea(env), `${PLUGIN_NAME}.js`)

/** What the plugin slot needs to know about OpenCode. */
export const OPENCODE_PLUGIN: IdePluginDescription = {
  pluginArea,
  slotRoot,
  listEvidencePaths: (env) => [pluginArea(env)],
  listSlotFiles: (modulePath, env) => {
    const markUrl = pathToFileURL(join(dirname(modulePath), "programs", "opencode-tui-mark.js")).href
    const tui = openCodeTuiFile(markUrl)
    return [
      { path: slotRoot(env), content: openCodePluginFile(pathToFileURL(modulePath).href).content },
      { path: join(pluginArea(env), tui.path), content: tui.content },
    ]
  },
  listExtraCopies: NO_EXTRA_COPIES,
  registration: NO_REGISTRATION,
  userSteps: [],
  // OpenCode watches its plugin folder and loads a new file before the next message of a session.
  activationStep: 'send the next message, OpenCode loads the plugin by itself (if it does not, run "opencode reload")',
}
