import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { Logger } from "../src/logging.js"
import { cmoniqToolsPath, loadRegisteredIdeTools, readRegisteredIdeHooks } from "../src/manifest.js"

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

test("IDE plugin entrypoints use cmoniq-tools.json with zero hardcoded external tools", () => {
  const entrypoints = [
    "../../programs/opencode/plugin.js",
    "../../programs/antigravity/scripts/agentic-ide-hook.mjs",
    "../../programs/claude-code/bin/agentic-ide-hook.mjs",
  ]
  for (const rel of entrypoints) {
    const source = readFileSync(new URL(rel, import.meta.url), "utf8")
    ok(source.includes("loadRegisteredIdeTools"), `${rel} loads registered tools via manifest`)
    ok(!source.includes("createRizzstructionsTool"), `${rel} does not hardcode rizzstructions`)
    ok(!source.includes("createDefaultSessionContractTool"), `${rel} does not hardcode rattorney`)
  }
})

test("pack_plugin.mjs bundles neither personal skills nor downstream tools", () => {
  const source = readFileSync(new URL("../../scripts/pack_plugin.mjs", import.meta.url), "utf8")
  ok(!source.includes("02_configs"), "pack_plugin.mjs does not copy personal skills from 02_configs")
  ok(!source.includes("simon-harness"), "pack_plugin.mjs does not reference simon-harness")
  ok(!source.includes("cmoniq-rizzstructions"), "pack_plugin.mjs does not bundle rizzstructions")
  ok(!source.includes("cmoniq-rattorney"), "pack_plugin.mjs does not bundle rattorney")
})
