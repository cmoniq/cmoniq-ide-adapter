export {
  collectDaemonFingerprint,
  DEFAULT_HOOK_DAEMON_CLIENT_TIMEOUT_MS,
  DEFAULT_HOOK_DAEMON_IDLE_MS,
  FORWARDED_ENV_KEYS,
  HOOK_DAEMON_ENV,
  HOOK_DAEMON_IDLE_ENV,
  HOOK_DAEMON_PROTOCOL_VERSION,
  hookDaemonSocketPath,
  hookDaemonSocketPathForEnv,
  hookDaemonStateDir,
  hookDaemonToolsScope,
  pickForwardedEnv,
  type HookDaemonIdentity,
  type HookDaemonRequest,
  type HookDaemonResponse,
} from "./protocol.js"
export { sendHookToDaemon, type HookDaemonClientOutcome } from "./client.js"
export { startHookDaemon, type HookDaemonHandle, type StartHookDaemonOptions } from "./server.js"
export {
  HookDaemonAlreadyRunningError,
  hookDaemonLockPath,
  hookDaemonSpawnGatePath,
} from "./singleton-lock.js"
