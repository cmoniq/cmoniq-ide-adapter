/**
 * The plugin of the interface for OpenCode.
 *
 * Every hook is handed to the runner of the interface, which turns the payload into the
 * common event, asks the built-in adapter tools plus every tool registered in
 * `~/.config/cmoniq/cmoniq-tools.json`, and carries their actions into OpenCode.
 *
 * Where `@cmoniq/cmoniq-ide-adapter` is looked for, first match wins:
 *
 * 1. the build in the checkout - so a change takes effect while the plugin is developed in place;
 * 2. the packed copy in the plugin - so an installed plugin needs nothing but Node.
 *
 * Plain JavaScript on purpose: it runs under the Node of the machine without a build step.
 */

import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const pluginRoot = dirname(fileURLToPath(import.meta.url))

/** The folder of the package of the interface: the checkout the plugin is developed in. */
const PACKAGE_ROOT = join(pluginRoot, "..", "..")

const INTERFACE_CANDIDATES = [
  join(pluginRoot, "..", "..", "dist", "src", "index.js"),
  join(pluginRoot, "runtime", "node_modules", "@cmoniq", "cmoniq-ide-adapter", "dist", "src", "index.js"),
]

/** Load `@cmoniq/cmoniq-ide-adapter` from the first available location. */
async function loadInterfaceModule() {
  const path = INTERFACE_CANDIDATES.find((candidate) => existsSync(candidate))
  if (!path) {
    throw new Error(
      `ERROR: @cmoniq/cmoniq-ide-adapter is in none of the places this plugin looks for it:\n` +
        `  ${INTERFACE_CANDIDATES.join("\n  ")}\n` +
        `  The plugin cannot wire the interface without it.\n` +
        `  To build the interface in the checkout: cd ${PACKAGE_ROOT} && npm run build`,
    )
  }
  return import(pathToFileURL(path).href)
}

export default {
  id: "cmoniq-ide-adapter",

  async setup(ctx) {
    const interfaceModule = await loadInterfaceModule()
    // The worktree of a session belongs to rattorney: the program of the interface registers
    // the strategy of the worktree and removes the worktree whose branch has landed.
    const tools = [
      interfaceModule.createLifecycleEventsTool(),
      ...(typeof interfaceModule.createTelemetryUsageTool === "function" ? [interfaceModule.createTelemetryUsageTool()] : []),
      interfaceModule.createAgentSettingsTool(),
      ...(await interfaceModule.loadRegisteredIdeTools()),
    ]
    const stopProgram = await interfaceModule.createOpenCodeProgram(ctx, { tools })
    // The teardown ends the subscription to the bus of the server and the strategy of the
    // worktree stays: the server keeps the checkouts it knows.
    return () => {
      stopProgram?.()
    }
  },
}
