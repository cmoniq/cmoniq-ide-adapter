/**
 * The module of the focus of a session.
 *
 * The module holds the abilities a focus can name, the store of the focus and the tool that sets
 * it. It holds no gate, no delivery and no release: the hosts of the machine decide what a
 * focus means for their work.
 */

export {
  ABILITY_KINDS,
  formatAbility,
  parseAbility,
  unknownAbilities,
  type Ability,
  type AbilityKind,
} from "./abilities.js"

export {
  WORK_FOCUS_KEEP_DAYS,
  WORK_FOCUS_STATE_DIR_ENV,
  clearFocus,
  countToolCall,
  focusFile,
  focusIsStale,
  focusStateDir,
  pruneStaleFocusFiles,
  readFocus,
  readSessionTargets,
  sessionTargetsFile,
  writeFocus,
  writeSessionTargets,
  type FocusStaleness,
  type WorkFocus,
} from "./focus-store.js"

export {
  abilityCatalogFile,
  readAbilityCatalog,
  readAbilityCatalogWithProfiles,
  readFocusProfiles,
  writeAbilityCatalog,
  type AbilityCatalog,
  type FocusProfiles,
} from "./ability-catalog.js"

export {
  RATTORNEY_TOOL_NAME,
  RIZZSTRUCTIONS_TOOL_NAME,
  discoverNativeIdeSkills,
  focusWorkOwner,
  isCmoniqToolEnabledInRegistry,
  resolveAbilityCatalog,
  type FocusWorkOwner,
} from "./native-skills.js"

export {
  FOCUS_WORK_ARGUMENT_SCHEMA,
  FOCUS_WORK_DESCRIPTION,
  FOCUS_WORK_TOOL_NAME,
  focusWorkDescription,
  formatFocusMenu,
  resolveFocusInput,
  runFocusWork,
  type FocusInputResolution,
  type FocusWorkOptions,
  type FocusWorkOutcome,
} from "./focus-work-tool.js"
