import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { dispatchEvent } from "../src/dispatcher.js"
import { createInterfaceLogger, type Logger } from "../src/logging.js"
import { cmoniqToolsPath, loadRegisteredIdeTools, readRegisteredIdeHooks } from "../src/manifest.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { runHook } from "../src/runner.js"

function makeWarnCapture() {
  const warnings: string[] = []
  const logger = {
    warn: (message: string) => warnings.push(message),
    info: () => {},
    debug: () => {},
    error: () => {},
  } as unknown as Logger
  return { warnings, logger }
}

test("cmoniqToolsPath respects CMONIQ_TOOLS_FILE and XDG_CONFIG_HOME", () => {
  strictEqual(
    cmoniqToolsPath({ CMONIQ_TOOLS_FILE: "/tmp/custom-tools.json" }),
    "/tmp/custom-tools.json",
  )
  strictEqual(
    cmoniqToolsPath({ XDG_CONFIG_HOME: "/tmp/xdg-cfg" }),
    "/tmp/xdg-cfg/cmoniq/cmoniq-tools.json",
  )
})

test("missing cmoniq-tools.json returns empty list without warning", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cmoniq-manifest-missing-"))
  const { warnings, logger } = makeWarnCapture()
  const tools = await loadRegisteredIdeTools({
    env: { CMONIQ_TOOLS_FILE: join(dir, "does-not-exist.json") },
    logger,
  })
  deepStrictEqual(tools, [])
  deepStrictEqual(warnings, [])
})

test("loads enabled IDE tools, ignores non-IDE tools and disabled hooks, and skips missing entries cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cmoniq-manifest-valid-"))
  const modPath = join(dir, "sample-tool.mjs")
  writeFileSync(
    modPath,
    `export function createAlpha() {
      return { id: "alpha", handle: () => [{ kind: "say", text: "from alpha" }] }
    }
    export function createBeta() {
      return { id: "beta", handle: () => [] }
    }
    export function createBroken() {
      throw new Error("boom")
    }
    `,
  )

  const manifestPath = join(dir, "cmoniq-tools.json")
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        version: 1,
        tools: {
          reqcoon: { package: "@cmoniq/cmoniq-reqcoon" },
          sample: {
            package: "@cmoniq/sample",
            ideHooks: [
              { id: "alpha", entry: modPath, create: "createAlpha" },
              { id: "disabled", entry: modPath, create: "createBeta", enabled: false },
              { id: "broken", entry: modPath, create: "createBroken" },
              { id: "missing-export", entry: modPath, create: "doesNotExist" },
              { id: "beta", entry: modPath, create: "createBeta" },
            ],
          },
          uninstalled: {
            package: "@cmoniq/uninstalled",
            ideHooks: [{ id: "gone", entry: join(dir, "removed.mjs"), create: "createGone" }],
          },
        },
      },
      null,
      2,
    ),
  )

  const { warnings, logger } = makeWarnCapture()
  const hooks = readRegisteredIdeHooks({ env: { CMONIQ_TOOLS_FILE: manifestPath }, logger })
  strictEqual(hooks.length, 5)

  const tools = await loadRegisteredIdeTools({ env: { CMONIQ_TOOLS_FILE: manifestPath }, logger })
  deepStrictEqual(
    tools.map((t) => t.id),
    ["alpha", "beta"],
  )
  const actions = await tools[0].handle({ kind: "prompt", ide: "claude-code", sessionId: "s1", prompt: "hi", origin: "user", marks: [], ideDetails: {}, sources: {} })
  deepStrictEqual(actions, [{ kind: "say", text: "from alpha" }])
  ok(warnings.length >= 3, "logs warnings for missing entry, missing export, and throwing factory")
})

test("malformed cmoniq-tools.json fails open with a warning", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cmoniq-manifest-bad-"))
  const manifestPath = join(dir, "cmoniq-tools.json")
  writeFileSync(manifestPath, "{ not valid json")
  const { warnings, logger } = makeWarnCapture()
  const tools = await loadRegisteredIdeTools({ env: { CMONIQ_TOOLS_FILE: manifestPath }, logger })
  deepStrictEqual(tools, [])
  strictEqual(warnings.length, 1)
})

test("IDE plugin entrypoints contain zero hardcoded downstream tools (static boundary guard)", () => {
  const entrypoints = [
    "../../programs/opencode/plugin.js",
    "../../programs/antigravity/scripts/agentic-ide-hook.mjs",
    "../../programs/claude-code/bin/agentic-ide-hook.mjs",
  ]
  for (const rel of entrypoints) {
    const source = readFileSync(new URL(rel, import.meta.url), "utf8")
    ok(!source.includes("createRizzstructionsTool"), `${rel} does not hardcode rizzstructions`)
    ok(!source.includes("createDefaultSessionContractTool"), `${rel} does not hardcode rattorney`)
  }
})

test("Claude Code and Antigravity hook scripts execute tools loaded from CMONIQ_TOOLS_FILE at runtime", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cmoniq-hook-runtime-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const modPath = join(dir, "hook-probe-tool.mjs")
  writeFileSync(
    modPath,
    `export function createHookProbeTool() {
      return {
        id: "hook-probe",
        handle: (event) => event.kind === "prompt" ? [{ kind: "say", text: "hook-manifest-loaded" }] : [],
      }
    }\n`,
    "utf8",
  )
  const manifestPath = join(dir, "cmoniq-tools.json")
  writeFileSync(
    manifestPath,
    JSON.stringify({
      version: 1,
      tools: {
        "hook-probe": {
          enabled: true,
          ideHooks: [{ id: "hook-probe", entry: modPath, create: "createHookProbeTool" }],
        },
      },
    }),
    "utf8",
  )

  const env = { ...process.env, CMONIQ_TOOLS_FILE: manifestPath, XDG_STATE_HOME: join(dir, "state") }
  const cases = [
    {
      name: "claude-code",
      script: fileURLToPath(new URL("../../programs/claude-code/bin/agentic-ide-hook.mjs", import.meta.url)),
      payload: { hook_event_name: "UserPromptSubmit", session_id: "ses_cc_manifest", prompt: "hello", cwd: dir },
    },
    {
      name: "antigravity",
      script: fileURLToPath(new URL("../../programs/antigravity/scripts/agentic-ide-hook.mjs", import.meta.url)),
      payload: {
        hookEventName: "PreInvocation",
        conversationId: "ses_ag_manifest",
        invocationNum: 0,
        lastUserInput: "hello",
        cwd: dir,
      },
    },
  ]

  for (const item of cases) {
    const run = spawnSync(process.execPath, [item.script], {
      input: JSON.stringify(item.payload),
      encoding: "utf8",
      env,
    })
    strictEqual(run.status, 0, `${item.name} hook failed: ${run.stderr}`)
    ok(
      run.stdout.includes("hook-manifest-loaded"),
      `${item.name} hook stdout must include registered tool output, got: ${run.stdout} (stderr: ${run.stderr})`,
    )
  }
})

test("pack_plugin.mjs bundles neither personal skills nor downstream tools", () => {
  const source = readFileSync(new URL("../../scripts/pack_plugin.mjs", import.meta.url), "utf8")
  ok(!source.includes("02_configs"), "pack_plugin.mjs does not copy personal skills from 02_configs")
  ok(!source.includes(`${["sim", "on"].join("")}-harness`), "pack_plugin.mjs does not reference the harness of the workspace")
  ok(!source.includes("cmoniq-rizzstructions"), "pack_plugin.mjs does not bundle rizzstructions")
  ok(!source.includes("cmoniq-rattorney"), "pack_plugin.mjs does not bundle rattorney")
})

test("loadRegisteredIdeTools and dispatchEvent stably order tools by Tool.order (lower first, default 0)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cmoniq-manifest-order-"))
  const modPath = join(dir, "ordered-tools.mjs")
  writeFileSync(
    modPath,
    `export function createConsumer() {
      return { id: "consumer", order: 10, handle: () => [{ kind: "say", text: "consumer" }] }
    }
    export function createProducerA() {
      return { id: "producer-a", handle: () => [{ kind: "say", text: "producer-a" }] }
    }
    export function createProducerB() {
      return { id: "producer-b", order: Number.NaN, handle: () => [{ kind: "say", text: "producer-b" }] }
    }
    export function createEarly() {
      return { id: "early", order: -5, handle: () => [{ kind: "say", text: "early" }] }
    }
    `,
  )

  const manifestPath = join(dir, "cmoniq-tools.json")
  writeFileSync(
    manifestPath,
    JSON.stringify({
      version: 1,
      tools: {
        consumerFirst: {
          ideHooks: [{ id: "consumer", entry: modPath, create: "createConsumer" }],
        },
        producersSecond: {
          ideHooks: [
            { id: "producer-a", entry: modPath, create: "createProducerA" },
            { id: "producer-b", entry: modPath, create: "createProducerB" },
            { id: "early", entry: modPath, create: "createEarly" },
          ],
        },
      },
    }),
  )

  const { logger } = makeWarnCapture()
  const loaded = await loadRegisteredIdeTools({ env: { CMONIQ_TOOLS_FILE: manifestPath }, logger })
  deepStrictEqual(
    loaded.map((t) => t.id),
    ["early", "producer-a", "producer-b", "consumer"],
  )

  // dispatchEvent enforces the same stable order even when tools are passed directly out of order.
  const seen: string[] = []
  let published = false
  const event = {
    kind: "prompt" as const,
    ide: "claude-code" as const,
    sessionId: "ses_order",
    prompt: "hello",
    origin: "user" as const,
    marks: ["UserPromptSubmit"],
    ideDetails: {},
    sources: {},
  }
  await dispatchEvent(
    event,
    [
      {
        id: "consumer",
        order: 10,
        handle: () => {
          seen.push(`consumer:published=${published}`)
          return []
        },
      },
      {
        id: "producer-1",
        handle: () => {
          published = true
          seen.push("producer-1")
          return []
        },
      },
      {
        id: "producer-2",
        handle: () => {
          seen.push("producer-2")
          return []
        },
      },
    ],
    createClaudeCodeAdapter(),
    { event, payload: {} },
    logger,
  )
  deepStrictEqual(seen, ["producer-1", "producer-2", "consumer:published=true"])
})

test("loadRegisteredIdeTools preserves Tool.onHandoff when wrapping with registryTool", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cmoniq-manifest-handoff-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const modPath = join(dir, "handoff-tool.mjs")
  writeFileSync(
    modPath,
    `export const observed = []
    export function createHandoffTool() {
      return {
        id: "handoff-probe",
        handle: (event) => event.kind === "tool.after" ? [{ kind: "attach", text: "warning notice" }] : [],
        onHandoff: (outcome) => {
          observed.push({ tool: outcome.tool, statuses: outcome.actions.map((a) => a.status) })
        },
      }
    }\n`,
    "utf8",
  )

  const manifestPath = join(dir, "cmoniq-tools.json")
  writeFileSync(
    manifestPath,
    JSON.stringify({
      version: 1,
      tools: {
        rattorney: {
          ideHooks: [{ id: "handoff-probe", entry: modPath, create: "createHandoffTool" }],
        },
      },
    }),
    "utf8",
  )

  const { logger } = makeWarnCapture()
  const loaded = await loadRegisteredIdeTools({ env: { CMONIQ_TOOLS_FILE: manifestPath }, logger })
  strictEqual(loaded.length, 1)
  strictEqual(loaded[0]!.registryTool, "rattorney")
  strictEqual(typeof loaded[0]!.onHandoff, "function", "withRegistryTool must preserve onHandoff")

  const res = await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: loaded,
    payload: {
      hook_event_name: "PostToolUse",
      session_id: "ses_handoff_manifest",
      tool_name: "Read",
      tool_input: { file_path: join(dir, "a.txt") },
      tool_response: { content: "ok" },
      cwd: dir,
    },
    logger: createInterfaceLogger({ console: false }),
  })
  ok(res.stdout.includes("warning notice"), "attached warning is carried to Claude Code")

  const mod = (await import(`file://${modPath}`)) as { observed: Array<{ tool: string; statuses: string[] }> }
  deepStrictEqual(mod.observed, [{ tool: "handoff-probe", statuses: ["emitted"] }])
})
