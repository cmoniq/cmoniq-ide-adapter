import assert from "node:assert/strict"
import test from "node:test"

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { cmoniqToolsPath } from "@cmoniq/cmoniq-config"
import { toolProposals, toolRegistryPath } from "../src/settings/agent-settings.js"

/** A registry with one tool that asks for one permission. */
function registryAsking(resource: string): string {
  return JSON.stringify({
    version: 1,
    tools: { asker: { agentPermissions: [{ kind: "command", resource, effect: "allow" }] } },
  })
}

test("the registry path of the agent settings is the shared path of cmoniq-config", () => {
  const env: NodeJS.ProcessEnv = { HOME: "/home/someone", XDG_CONFIG_HOME: "/xdg", CMONIQ_TOOLS_FILE: "/elsewhere/tools.json" }
  assert.equal(toolRegistryPath(env), cmoniqToolsPath(env))
  assert.equal(toolRegistryPath(env), "/elsewhere/tools.json")
})

test("the proposals of the tools come from the registry that CMONIQ_TOOLS_FILE names", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-registry-path-"))
  try {
    const xdg = join(home, "config")
    mkdirSync(join(xdg, "cmoniq"), { recursive: true })
    writeFileSync(join(xdg, "cmoniq", "cmoniq-tools.json"), registryAsking("default-registry"), "utf8")
    const named = join(home, "named-tools.json")
    writeFileSync(named, registryAsking("named-registry"), "utf8")

    const proposals = toolProposals({ HOME: home, XDG_CONFIG_HOME: xdg, CMONIQ_TOOLS_FILE: named })

    assert.deepEqual(proposals.map((proposal) => proposal.entry.resource), ["named-registry"])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

/** A machine whose registry holds the given text; the registry is named by CMONIQ_TOOLS_FILE. */
function machineWithRegistry(text: string): { readonly env: NodeJS.ProcessEnv; readonly home: string; readonly registry: string } {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-registry-reader-"))
  const registry = join(home, "tools.json")
  writeFileSync(registry, text, "utf8")
  return { env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), CMONIQ_TOOLS_FILE: registry }, home, registry }
}

test("a registry without a version is refused by the shared reader, naming the file", () => {
  const machine = machineWithRegistry(JSON.stringify({ tools: {} }))
  try {
    assert.throws(() => toolProposals(machine.env), (error: Error) => error.message.includes(machine.registry))
  } finally {
    rmSync(machine.home, { recursive: true, force: true })
  }
})

test("a registry that is not there gives no proposals", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-registry-reader-"))
  try {
    assert.deepEqual(toolProposals({ HOME: home, CMONIQ_TOOLS_FILE: join(home, "absent.json") }), [])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("a readPath permission of the shared vocabulary is refused, because the adapter cannot write it into an IDE", () => {
  const machine = machineWithRegistry(
    JSON.stringify({
      version: 1,
      tools: { reader: { agentPermissions: [{ kind: "readPath", resource: "/srv", effect: "allow" }] } },
    }),
  )
  try {
    assert.throws(() => toolProposals(machine.env), /the tool reader has the kind readPath/)
  } finally {
    rmSync(machine.home, { recursive: true, force: true })
  }
})
