import assert from "node:assert/strict"
import test from "node:test"

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"

import {
  antigravityCovers,
  antigravityFiles,
  antigravityRule,
  antigravityTargetEntries,
  adoptAntigravityFile,
  mergeAntigravityFile,
  missingAntigravityEntries,
  parseAntigravityRule,
} from "../src/settings/antigravity.js"
import { planProposals, toolProposals } from "../src/settings/agent-settings.js"

/**
 * The permissions of the agent.
 *
 * The merge writes the approved entries into the files of Antigravity, removes the entries the
 * adapter owned and that the lock no longer holds, and leaves every other entry of the file as
 * it is - a grant that a person made by hand is not the adapter's to touch.
 */
test("the rule of Antigravity names the kind and the resource of the entry", () => {
  assert.equal(antigravityRule({ kind: "command", resource: "git add", effect: "allow" }), "command(git add)")
  assert.equal(
    antigravityRule({ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }),
    "mcp(rattorney/read_request)",
  )
  assert.deepEqual(parseAntigravityRule("mcp(rattorney/read_request)"), {
    kind: "mcp",
    resource: "rattorney/read_request",
    effect: "allow",
  })
  assert.equal(parseAntigravityRule("not a rule"), undefined)
})

test("the merge writes the approved entries and leaves the grants of the person alone", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-settings-"))
  try {
    const path = join(home, "settings.json")
    writeFileSync(
      path,
      JSON.stringify({ model: "Gemini", permissions: { allow: ["command(git add)", "command(ls)"] } }),
      "utf8",
    )

    const report = mergeAntigravityFile(
      path,
      "cli",
      [{ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }],
      [],
    )

    assert.deepEqual(report.written, ["mcp(rattorney/read_request)"])
    const document = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    assert.equal(document["model"], "Gemini")
    const permissions = document["permissions"] as { allow: string[] }
    assert.deepEqual(
      permissions.allow.sort(),
      ["command(git add)", "command(ls)", "mcp(rattorney/read_request)"],
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("the merge removes the entries the adapter owned and that the lock no longer holds", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-settings-"))
  try {
    const path = join(home, "settings.json")
    writeFileSync(
      path,
      JSON.stringify({ permissions: { allow: ["command(git add)", "mcp(rattorney/read_request)"] } }),
      "utf8",
    )

    const report = mergeAntigravityFile(
      path,
      "cli",
      [],
      [{ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }],
    )

    assert.deepEqual(report.removed, ["mcp(rattorney/read_request)"])
    const document = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    const permissions = document["permissions"] as { allow: string[] }
    assert.deepEqual(permissions.allow, ["command(git add)"])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("the merge of the desktop front end writes under the grants of the user", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-settings-"))
  try {
    const path = join(home, "config.json")
    writeFileSync(
      path,
      JSON.stringify({ userSettings: { globalPermissionGrants: { allow: ["command(ls)"] } }, theme: "dark" }),
      "utf8",
    )

    mergeAntigravityFile(path, "desktop", [{ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }], [])

    const document = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    assert.equal(document["theme"], "dark")
    const userSettings = document["userSettings"] as { globalPermissionGrants: { allow: string[] } }
    assert.deepEqual(userSettings.globalPermissionGrants.allow.sort(), ["command(ls)", "mcp(rattorney/read_request)"])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("the plan holds the permissions of the tools and of the personal file", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-settings-"))
  try {
    const config = join(home, "config", "cmoniq")
    mkdirSync(config, { recursive: true })
    writeFileSync(
      join(config, "cmoniq-tools.json"),
      JSON.stringify({
        version: 1,
        tools: {
          rattorney: { agentPermissions: [{ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }] },
        },
      }),
      "utf8",
    )
    writeFileSync(
      join(config, "agent-settings.json"),
      JSON.stringify({ entries: [{ kind: "command", resource: "git add", effect: "allow" }] }),
      "utf8",
    )
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config") }

    assert.deepEqual(toolProposals(env), [
      { tool: "rattorney", entry: { kind: "mcp", resource: "rattorney/read_request", effect: "allow" } },
    ])
    assert.deepEqual(planProposals(env), [
      { kind: "mcp", resource: "rattorney/read_request", effect: "allow" },
      { kind: "command", resource: "git add", effect: "allow" },
    ])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("a rule of Antigravity covers the grants of the same effect that it reaches", () => {
  const wildcard = parseAntigravityRule("command(*)")
  const server = parseAntigravityRule("mcp(rattorney/*)")
  const exact = parseAntigravityRule("command(git add)")
  assert.ok(wildcard && server && exact)

  assert.equal(antigravityCovers(wildcard, parseAntigravityRule("command(ls)")!), true)
  assert.equal(antigravityCovers(server, parseAntigravityRule("mcp(rattorney/read_request)")!), true)
  assert.equal(antigravityCovers(exact, parseAntigravityRule("command(git add)")!), true)
  assert.equal(antigravityCovers(exact, parseAntigravityRule("command(git push)")!), false)
  assert.equal(antigravityCovers(wildcard, parseAntigravityRule("mcp(rattorney/read_request)")!), false)
  assert.equal(
    antigravityCovers(wildcard, { kind: "command", resource: "ls", effect: "ask" }),
    false,
    "a rule of another effect covers nothing",
  )
})

test("the entries that a file of Antigravity does not hold are named", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-settings-"))
  try {
    const path = join(home, ".gemini", "antigravity-cli", "settings.json")
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ permissions: { allow: ["command(git add)"] } }), "utf8")
    const entries = [
      { kind: "command" as const, resource: "git add", effect: "allow" as const },
      { kind: "mcp" as const, resource: "rattorney/*", effect: "allow" as const },
    ]

    assert.deepEqual(missingAntigravityEntries(path, "cli", entries), ["mcp(rattorney/*)"])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("the adoption removes the grants that an approved rule already covers", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-settings-"))
  try {
    const path = join(home, ".gemini", "antigravity-cli", "settings.json")
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(
      path,
      JSON.stringify({
        colorScheme: "dark",
        permissions: {
          allow: ["command(git add)", "command(*)", "mcp(rattorney/*)", "mcp(rattorney/read_request)"],
          deny: [],
          ask: [],
        },
      }),
      "utf8",
    )
    const entries = [
      { kind: "command" as const, resource: "*", effect: "allow" as const },
      { kind: "mcp" as const, resource: "rattorney/*", effect: "allow" as const },
    ]

    const report = adoptAntigravityFile(path, "cli", entries)

    assert.deepEqual([...report.removed].sort(), ["command(git add)", "mcp(rattorney/read_request)"])
    assert.deepEqual([...report.kept].sort(), ["command(*)", "mcp(rattorney/*)"])
    const document = JSON.parse(readFileSync(path, "utf8")) as {
      colorScheme: string
      permissions: { allow: string[] }
    }
    assert.equal(document.colorScheme, "dark", "the file keeps what the adapter does not own")
    assert.deepEqual(document.permissions.allow.sort(), ["command(*)", "mcp(rattorney/*)"])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("antigravityTargetEntries includes Windows desktop config.json when ANTIGRAVITY_WINDOWS_CONFIG_DIR exists", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-win-agy-"))
  const winConfigDir = join(home, "win-gemini-config")
  mkdirSync(winConfigDir, { recursive: true })
  try {
    const withoutWin = antigravityTargetEntries({ HOME: home })
    assert.equal(withoutWin.length, 2)
    assert.equal(antigravityFiles({ HOME: home }).windowsDesktop, undefined)

    const withWin = antigravityTargetEntries({ HOME: home, ANTIGRAVITY_WINDOWS_CONFIG_DIR: winConfigDir })
    assert.equal(withWin.length, 3)
    assert.deepEqual(withWin[2], ["desktop", join(winConfigDir, "config.json")])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
