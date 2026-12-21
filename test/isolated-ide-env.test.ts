/**
 * The environment of a machine of its own puts every file ide-adapter resolves inside its root.
 *
 * The tests start from an environment that points every variable at a "real machine", the way the
 * shell of a developer does (`OPENCODE_CONFIG_DIR` pinned to the live harness), so that a variable
 * the isolation misses shows as a path outside the root.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { join, relative, isAbsolute } from "node:path"
import {
  AGENTIC_IDES,
  isolatedIdeEnv,
  interactiveActivityPath,
  lifecycleEventsLogPath,
  opencodeConfigDir,
  pluginAreaDir,
  serverLogPath,
  skillAreaDir,
} from "../src/index.js"

const REAL = "/real-machine"

/** The environment of a developer whose every location variable points at the real machine. */
const realMachineEnv: NodeJS.ProcessEnv = {
  HOME: join(REAL, "home"),
  XDG_CONFIG_HOME: join(REAL, "config"),
  XDG_DATA_HOME: join(REAL, "data"),
  XDG_STATE_HOME: join(REAL, "state"),
  OPENCODE_CONFIG_DIR: join(REAL, "harness", ".opencode"),
}

/** Whether a path lies inside a folder. */
function isInside(path: string, folder: string): boolean {
  const rel = relative(folder, path)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

test("every IDE keeps its skills and its plugins inside the root", () => {
  const root = "/tmp/isolated"
  const env = { ...realMachineEnv, ...isolatedIdeEnv(root) }
  for (const ide of AGENTIC_IDES) {
    assert.ok(isInside(skillAreaDir(ide, env), root), `${ide}: skills at ${skillAreaDir(ide, env)}`)
    assert.ok(isInside(pluginAreaDir(ide, env), root), `${ide}: plugins at ${pluginAreaDir(ide, env)}`)
  }
})

test("the logs and the state ide-adapter writes lie inside the root", () => {
  const root = "/tmp/isolated"
  const env = { ...realMachineEnv, ...isolatedIdeEnv(root) }
  for (const path of [lifecycleEventsLogPath(env), interactiveActivityPath(env), serverLogPath(env)]) {
    assert.ok(isInside(path, root), path)
  }
})

test("a location without its XDG variable follows the HOME of the env, not the home of the process", () => {
  const env: NodeJS.ProcessEnv = { HOME: "/tmp/only-home" }
  assert.equal(opencodeConfigDir(env), join("/tmp/only-home", ".config", "opencode"))
  assert.equal(lifecycleEventsLogPath(env).startsWith(join("/tmp/only-home", ".local", "state")), true)
  assert.equal(interactiveActivityPath(env).startsWith(join("/tmp/only-home", ".local", "state")), true)
  assert.equal(serverLogPath(env).startsWith(join("/tmp/only-home", ".local", "share")), true)
})
