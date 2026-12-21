import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { mcpServerWired } from "../src/index.js"

/**
 * The wiring of an agentic IDE to an MCP server.
 *
 * The tools of a tool reach an IDE through its wiring, so the wiring decides what a skill may
 * name. Every test runs in a home of its own and never reads the home of the developer.
 */

interface Fixture {
  readonly home: string
  readonly env: NodeJS.ProcessEnv
  readonly cleanup: () => void
}

function fixture(): Fixture {
  const home = mkdtempSync(join(tmpdir(), "ide-mcp-wiring-"))
  return { home, env: { HOME: home }, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

/** Write the configuration of an IDE in the home of the fixture. */
function writeConfig(fix: Fixture, path: string, content: string): void {
  const file = join(fix.home, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, "utf8")
}

/** The IDEs that name their MCP servers in a file, and the file they name them in. */
const IDE_CONFIGS = [
  { ide: "antigravity", path: join(".gemini", "config", "mcp_config.json") },
  { ide: "claude-code", path: ".claude.json" },
] as const

for (const { ide, path } of IDE_CONFIGS) {
  test(`${ide} is wired when its MCP config names the server`, () => {
    const fix = fixture()
    try {
      writeConfig(fix, path, JSON.stringify({ mcpServers: { rattorney: { command: "rattorney" } } }))
      assert.equal(mcpServerWired(ide, "rattorney", fix.env), true)
    } finally {
      fix.cleanup()
    }
  })

  test(`${ide} is not wired when its MCP config names another server`, () => {
    const fix = fixture()
    try {
      writeConfig(fix, path, JSON.stringify({ mcpServers: { reqcoon: { command: "reqcoon" } } }))
      assert.equal(mcpServerWired(ide, "rattorney", fix.env), false)
    } finally {
      fix.cleanup()
    }
  })

  test(`${ide} is not wired without an MCP config`, () => {
    const fix = fixture()
    try {
      assert.equal(mcpServerWired(ide, "rattorney", fix.env), false)
    } finally {
      fix.cleanup()
    }
  })

  test(`${ide} is not wired with an MCP config that cannot be read`, () => {
    const fix = fixture()
    try {
      writeConfig(fix, path, "{ not json")
      assert.equal(mcpServerWired(ide, "rattorney", fix.env), false)
    } finally {
      fix.cleanup()
    }
  })
}

test("OpenCode carries the tools of rattorney in its plugin and is always wired", () => {
  const fix = fixture()
  try {
    assert.equal(mcpServerWired("opencode", "rattorney", fix.env), true)
  } finally {
    fix.cleanup()
  }
})

test("codex is wired when config.toml holds the table of the server", () => {
  const fix = fixture()
  try {
    writeConfig(fix, join(".codex", "config.toml"), '[mcp_servers.node_repl]\nargs = []\n\n[mcp_servers.rattorney]\ncommand = "rattorney"\n')
    assert.equal(mcpServerWired("codex", "rattorney", fix.env), true)
    assert.equal(mcpServerWired("codex", "tracehound", fix.env), false)
  } finally {
    fix.cleanup()
  }
})

test("codex is not wired by a sub-table or a server whose name only starts the same", () => {
  const fix = fixture()
  try {
    writeConfig(fix, join(".codex", "config.toml"), '[mcp_servers.rattorney-old]\ncommand = "x"\n\n[mcp_servers.other.env]\nRATTORNEY = "1"\n')
    assert.equal(mcpServerWired("codex", "rattorney", fix.env), false)
  } finally {
    fix.cleanup()
  }
})

test("codex without config.toml is wired to nothing", () => {
  const fix = fixture()
  try {
    assert.equal(mcpServerWired("codex", "rattorney", fix.env), false)
  } finally {
    fix.cleanup()
  }
})
