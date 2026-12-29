/** The plugin in Codex: a marketplace that Codex adds, copies and lets the user trust. */
import { join } from "node:path"
import {
  CODEX_ACTIVATION_STEP,
  CODEX_TRUST_EXPIRED,
  CODEX_TRUST_STEP,
  codexCachedPluginFiles,
  codexRegistrationCommands,
  isCodexPluginRegistered,
  readCodexPluginTrustHashes,
} from "./codex-registration.js"
import {
  CODEX_PLUGIN_REF,
  codexConfigPath,
  codexHomeDir,
  codexPluginArea,
  codexSlotRoot,
  listCodexSlotFiles,
} from "./codex-slot-files.js"
import { NO_EXTRA_COPIES, type IdePluginDescription } from "./ide-plugin-description.js"

/** What the plugin slot needs to know about Codex. */
export const CODEX_PLUGIN: IdePluginDescription = {
  pluginArea: codexPluginArea,
  slotRoot: codexSlotRoot,
  // Codex creates the folder of the plugins with the first plugin, but the id of the installation
  // with the first run and the login file with the login.
  listEvidencePaths: (env) => [
    codexPluginArea(env),
    join(codexHomeDir(env), "installation_id"),
    join(codexHomeDir(env), "auth.json"),
  ],
  listSlotFiles: listCodexSlotFiles,
  listExtraCopies: NO_EXTRA_COPIES,
  registration: {
    listCommands: codexRegistrationCommands,
    listCopies: codexCachedPluginFiles,
    isDone: isCodexPluginRegistered,
  },
  userSteps: [
    {
      text: CODEX_TRUST_STEP,
      expiredText: CODEX_TRUST_EXPIRED,
      readApprovals: (env) => readCodexPluginTrustHashes(codexConfigPath(env), CODEX_PLUGIN_REF),
    },
  ],
  activationStep: CODEX_ACTIVATION_STEP,
}
