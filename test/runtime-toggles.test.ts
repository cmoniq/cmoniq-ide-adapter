import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { writeCmoniqToolsRegistry, type CmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import {
  clearRuntimeToggleCache,
  createAgentSettingsTool,
  createClaudeCodeAdapter,
  createLifecycleEventsTool,
  createOpenCodeAdapter,
  dispatchEvent,
  loadRegisteredIdeTools,
  readRegisteredIdeHooks,
  runHook,
  type Logger,
  type Tool,
} from "../src/index.js"

function makeWarnCapture() {
  const warnings: string[] = []
  const logger = {
    warn: (message: string) => warnings.push(message),
    info: () => {},
    debug: () => {},
    error: () => {},
    outcomeLine: () => ({ set: () => {}, end: () => {} }),
  } as unknown as Logger
  return { warnings, logger }
}

function makeScratch() {
  const dir = mkdtempSync(join(tmpdir(), "ide-toggles-"))
  const toolsFile = join(dir, "cmoniq-tools.json")
  const env: NodeJS.ProcessEnv = {
    HOME: join(dir, "home"),
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_STATE_HOME: join(dir, "state"),
    CMONIQ_TOOLS_FILE: toolsFile,
  }
  mkdirSync(env.HOME!, { recursive: true })
  return {
    dir,
    toolsFile,
    env,
    cleanup: () => {
      clearRuntimeToggleCache()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test("manifest skips rawTool.enabled === false and tags loaded tools with their owning registry tool key", async () => {
  const scratch = makeScratch()
  try {
    const modPath = join(scratch.dir, "multi-hook.mjs")
    writeFileSync(
      modPath,
      `export function createContract() {
        return { id: "rattorney-session-contract", handle: () => [{ kind: "say", text: "contract" }] }
      }
      export function createBudget() {
        return { id: "rattorney-read-budget", handle: () => [{ kind: "say", text: "budget" }] }
      }
      export function createDisabledToolHook() {
        return { id: "disabled-hook", handle: () => [{ kind: "say", text: "never" }] }
      }
      `,
      "utf8",
    )

    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      tools: {
        rattorney: {
          enabled: true,
          ideHooks: [
            { id: "request-contract", entry: modPath, create: "createContract" },
            { id: "read-budget", entry: modPath, create: "createBudget" },
          ],
        },
        mutedTool: {
          enabled: false,
          ideHooks: [{ id: "muted-hook", entry: modPath, create: "createDisabledToolHook" }],
        },
      },
    })

    const hooks = readRegisteredIdeHooks({ env: scratch.env })
    assert.deepEqual(
      hooks.map((h) => `${h.tool}:${h.id}`),
      ["rattorney:request-contract", "rattorney:read-budget"],
    )

    const tools = await loadRegisteredIdeTools({ env: scratch.env })
    assert.deepEqual(
      tools.map((t) => ({ id: t.id, registryTool: t.registryTool })),
      [
        { id: "rattorney-session-contract", registryTool: "rattorney" },
        { id: "rattorney-read-budget", registryTool: "rattorney" },
      ],
    )
  } finally {
    scratch.cleanup()
  }
})

test("runHook and dispatchEvent evaluate mtime-cached global, per-IDE, per-tool, and CMONIQ_DISABLED toggles live", async () => {
  const scratch = makeScratch()
  try {
    const modPath = join(scratch.dir, "live-tools.mjs")
    writeFileSync(
      modPath,
      `export function createRizz() {
        return { id: "rizzstructions", handle: () => [{ kind: "say", text: "rizz" }] }
      }
      export function createContract() {
        return { id: "rattorney-session-contract", handle: () => [{ kind: "say", text: "rat" }] }
      }
      `,
      "utf8",
    )

    const baseRegistry: CmoniqToolsRegistry = {
      version: 1,
      tools: {
        rizzstructions: {
          enabled: true,
          ideHooks: [{ id: "rizzstructions", entry: modPath, create: "createRizz" }],
        },
        rattorney: {
          enabled: true,
          ideHooks: [{ id: "request-contract", entry: modPath, create: "createContract" }],
        },
      },
    }
    writeCmoniqToolsRegistry(scratch.toolsFile, baseRegistry)

    const logPath = join(scratch.dir, "lifecycle.log")
    const registeredTools = await loadRegisteredIdeTools({ env: scratch.env })
    const allTools: Tool[] = [
      createLifecycleEventsTool({ logPath, activityPath: null }),
      createAgentSettingsTool({ env: scratch.env }),
      ...registeredTools,
    ]
    const { logger } = makeWarnCapture()
    const claudeAdapter = createClaudeCodeAdapter()
    const promptPayload = { hook_event_name: "UserPromptSubmit", session_id: "s-live", prompt: "hi", cwd: scratch.dir }

    // 1. All enabled initially.
    const rOn = await runHook({ adapter: claudeAdapter, tools: allTools, payload: promptPayload, logger, env: scratch.env })
    assert.match(rOn.stdout, /rizz/)
    assert.match(rOn.stdout, /rat/)
    assert.equal(existsSync(logPath), true)
    const linesAfterOn = readFileSync(logPath, "utf8").trim().split("\n").length

    // 2. Flip global enabled: false live without reloading tools -> zero output and zero new lifecycle lines.
    writeCmoniqToolsRegistry(scratch.toolsFile, { ...baseRegistry, enabled: false })
    const rGlobalOff = await runHook({ adapter: claudeAdapter, tools: allTools, payload: promptPayload, logger, env: scratch.env })
    assert.equal(rGlobalOff.stdout, "")
    assert.equal(readFileSync(logPath, "utf8").trim().split("\n").length, linesAfterOn)

    // 3. Disable only claude-code -> muted in claude-code, active in opencode.
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      ...baseRegistry,
      enabled: true,
      ides: { "claude-code": { enabled: false }, opencode: { enabled: true } },
    })
    const rClaudeOff = await runHook({ adapter: claudeAdapter, tools: allTools, payload: promptPayload, logger, env: scratch.env })
    assert.equal(rClaudeOff.stdout, "")

    const ocMessages: string[] = []
    const ocAdapter = createOpenCodeAdapter({
      session: { synthetic: async (input) => { ocMessages.push(input.text) } },
    })
    const ocEvent = {
      kind: "prompt" as const,
      ide: "opencode" as const,
      sessionId: "s-oc",
      prompt: "hi",
      origin: "user" as const,
      marks: ["metadata.origin:user"],
      ideDetails: {},
      sources: {},
    }
    const ocRes = await dispatchEvent(ocEvent, allTools, ocAdapter, { event: ocEvent, payload: {} }, logger, scratch.env)
    assert.equal(ocRes.carried, 2)
    assert.deepEqual(ocMessages, ["rizz", "rat"])

    // 4. Disable rattorney only in opencode -> rattorney-session-contract muted, rizzstructions still fires.
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      tools: {
        ...baseRegistry.tools,
        rattorney: { ...baseRegistry.tools["rattorney"], ides: { opencode: false } },
      },
    })
    ocMessages.length = 0
    const ocRattorneyOff = await dispatchEvent(ocEvent, allTools, ocAdapter, { event: ocEvent, payload: {} }, logger, scratch.env)
    assert.equal(ocRattorneyOff.carried, 1)
    assert.deepEqual(ocMessages, ["rizz"])

    // 5. Built-in agent-settings tool is muted when tools["agent-settings"].enabled === false.
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      tools: {
        ...baseRegistry.tools,
        "agent-settings": { enabled: false },
      },
    })
    const lockFile = join(scratch.env.XDG_CONFIG_HOME!, "cmoniq", "agent-settings.lock.json")
    const lockEditPayload = {
      hook_event_name: "PreToolUse",
      session_id: "s-live",
      tool_name: "Edit",
      tool_input: { file_path: lockFile },
      cwd: scratch.dir,
    }
    const rAgentSettingsOff = await runHook({
      adapter: claudeAdapter,
      tools: [createAgentSettingsTool({ env: scratch.env })],
      payload: lockEditPayload,
      logger,
      env: scratch.env,
    })
    assert.equal(rAgentSettingsOff.stdout, "")

    // 6. CMONIQ_DISABLED=1 mutes everything immediately even when config is enabled.
    writeCmoniqToolsRegistry(scratch.toolsFile, baseRegistry)
    const rEnvOff = await runHook({
      adapter: claudeAdapter,
      tools: allTools,
      payload: promptPayload,
      logger,
      env: { ...scratch.env, CMONIQ_DISABLED: "1" },
    })
    assert.equal(rEnvOff.stdout, "")
  } finally {
    scratch.cleanup()
  }
})

test("malformed cmoniq-tools.json fails open during live dispatch with a warning", async () => {
  const scratch = makeScratch()
  try {
    writeFileSync(scratch.toolsFile, "{ broken json", "utf8")
    const { warnings, logger } = makeWarnCapture()
    const tool: Tool = { id: "sample", handle: () => [{ kind: "say", text: "still works" }] }
    const res = await runHook({
      adapter: createClaudeCodeAdapter(),
      tools: [tool],
      payload: { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "hi", cwd: scratch.dir },
      logger,
      env: scratch.env,
    })
    assert.match(res.stdout, /still works/)
    assert.equal(warnings.length, 1)
  } finally {
    scratch.cleanup()
  }
})
