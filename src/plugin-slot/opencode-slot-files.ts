/**
 * The files of the slot of OpenCode: the plugin of the server and the plugin of the TUI.
 *
 * OpenCode discovers one file per plugin in the `plugins` folder of its configuration, and its TUI
 * loads a plugin from a folder of the plugins with a `tui.tsx` in it.
 */
import { join } from "node:path"
import { PLUGIN_NAME, type SlotFile } from "./slot-layout.js"

/** The file of the plugin of OpenCode: one module that wires the program of the interface. */
export function openCodePluginFile(moduleUrl: string): SlotFile {
  const content = `/**
 * The plugin of the agentic IDE adapter interface for OpenCode.
 *
 * Written by @cmoniq/cmoniq-ide-adapter - it names the build of the interface it wires.
 * Every tool registered in cmoniq-tools.json answers the events of the session through it.
 */
import {
  createAgentSettingsTool,
  createLifecycleEventsTool,
  createOpenCodeProgram,
  createTelemetryUsageTool,
  loadRegisteredIdeTools,
} from "${moduleUrl}"

export default {
  id: "${PLUGIN_NAME}",

  async setup(ctx) {
    const tools = [
      createLifecycleEventsTool(),
      createTelemetryUsageTool(),
      createAgentSettingsTool(),
      ...(await loadRegisteredIdeTools()),
    ]
    await createOpenCodeProgram(ctx, { tools })
  },
}
`
  return { path: "", content }
}

/** The name of the file OpenCode loads into its TUI from a folder of its plugins. */
const OPENCODE_TUI_FILE = "tui.tsx"

/**
 * The TUI plugin of OpenCode: it marks every prompt the developer types (SRQ-AIA-017).
 *
 * The TUI loads a plugin from a folder of the plugins with a `tui.tsx` in it; the plugin names
 * the module of the mark only, so the TUI does not load the whole interface.
 */
export function openCodeTuiFile(markUrl: string): SlotFile {
  const content = `/**
 * The TUI plugin of the agentic IDE adapter interface for OpenCode.
 *
 * Written by @cmoniq/cmoniq-ide-adapter - it names the build of the interface it wires.
 * It marks every prompt the developer types into the TUI, so the tools know a typed prompt from
 * a prompt that a program sends.
 */
import { markTypedPrompts } from "${markUrl}"

export default {
  id: "${PLUGIN_NAME}.tui",

  setup(context) {
    return markTypedPrompts(context.client)
  },
}
`
  return { path: join(PLUGIN_NAME, OPENCODE_TUI_FILE), content }
}
