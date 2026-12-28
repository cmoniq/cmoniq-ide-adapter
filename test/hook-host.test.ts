import { deepStrictEqual, equal } from "node:assert"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { sendHookToDaemon } from "../src/hook-daemon/client.js"
import { HOOK_DAEMON_PROTOCOL_VERSION } from "../src/hook-daemon/protocol.js"
import { startHookDaemon } from "../src/hook-daemon/server.js"
import type { ToolHost } from "../src/host.js"
import { createInterfaceLogger } from "../src/logging.js"
import { createHookToolHost, type HookHostIde } from "../src/programs/hook-host.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import { readAntigravityPayload, readClaudeCodePayload, readCodexPayload } from "./payloads.js"

/** Create a temporary git repo with one dedicated `session/<slug>` worktree. */
function createRepoWithSessionWorktree(sessionId: string): {
  readonly root: string
  readonly repo: string
  readonly worktree: string
  readonly cleanup: () => void
} {
  const root = mkdtempSync(join(tmpdir(), "host-worktree-"))
  const repo = join(root, "repo")
  const worktree = join(root, "wt-session")
  mkdirSync(repo, { recursive: true })
  const runGit = (cwd: string, args: string[]): void => {
    execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@localhost",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@localhost",
      },
    })
  }
  runGit(repo, ["init", "-b", "main"])
  writeFileSync(join(repo, "README.md"), "# test\n", "utf8")
  runGit(repo, ["add", "README.md"])
  runGit(repo, ["commit", "--no-verify", "-m", "init"])
  const slug = sessionId.replace(/^ses_/, "")
  runGit(repo, ["worktree", "add", "-b", `session/${slug}`, worktree])
  return {
    root,
    repo: realpathSync(repo),
    worktree: realpathSync(worktree),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

const HOOK_IDES: readonly HookHostIde[] = ["claude-code", "codex", "antigravity"]

for (const ide of HOOK_IDES) {
  test(`${ide} host resolves session worktree directory and falls back cleanly (SRQ-AIA-018)`, async () => {
    const fixture = createRepoWithSessionWorktree("ses_host_42")
    try {
      const host = createHookToolHost(ide, { fallbackDirectory: fixture.repo })
      equal(host.ide, ide)
      equal(host.mcp, undefined, `${ide} exposes no live runtime MCP mutation host`)
      equal(host.readSessionMessages, undefined)
      equal(host.sendProgramPrompt, undefined)

      equal(
        await host.resolveSessionDirectory("ses_host_42"),
        fixture.worktree,
        `${ide} resolves dedicated session/<slug> worktree`,
      )
      equal(
        await host.resolveSessionDirectory("ses_without_worktree"),
        fixture.repo,
        `${ide} falls back to workspace directory when session has no worktree`,
      )

      const throwing = createHookToolHost(ide, {
        fallbackDirectory: "/fallback/dir",
        resolveWorktree: () => {
          throw new Error("git unavailable")
        },
      })
      equal(await throwing.resolveSessionDirectory("ses_host_42"), "/fallback/dir")

      const withoutFallback = createHookToolHost(ide)
      equal(await withoutFallback.resolveSessionDirectory("ses_host_42"), undefined)
    } finally {
      fixture.cleanup()
    }
  })
}

test("Antigravity host normalizes WSL UNC fallback directory paths (SRQ-AIA-018)", async () => {
  const host = createHookToolHost("antigravity", {
    fallbackDirectory: "\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo",
    resolveWorktree: () => undefined,
  })
  equal(await host.resolveSessionDirectory("conv-1"), "/home/dev/repo")
})

test("Claude Code, Codex, and Antigravity hosts resolve configured MCP servers from each IDE config (SRQ-AIA-018)", async () => {
  const home = mkdtempSync(join(tmpdir(), "host-multi-ide-mcp-"))
  try {
    const codexHome = join(home, "custom-codex")
    const env: NodeJS.ProcessEnv = { HOME: home, CODEX_HOME: codexHome }

    // Claude Code: ~/.claude.json
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          rattorney: { type: "stdio", command: "rattorney", args: ["mcp"] },
          "claude-extra": { type: "stdio", command: "extra", args: [] },
          invalidNull: null,
        },
      }),
      "utf8",
    )

    // Codex: $CODEX_HOME/config.toml (bare + quoted tables; sub-table ignored)
    mkdirSync(codexHome, { recursive: true })
    writeFileSync(
      join(codexHome, "config.toml"),
      [
        "[mcp_servers.rattorney]",
        'command = "rattorney"',
        "",
        '[mcp_servers."codex-extra"]',
        'command = "extra"',
        "",
        "[mcp_servers.rattorney.env]",
        'DEBUG = "1"',
        "",
      ].join("\n"),
      "utf8",
    )

    // Antigravity: ~/.gemini/config/mcp_config.json
    const agConfig = join(home, ".gemini", "config", "mcp_config.json")
    mkdirSync(dirname(agConfig), { recursive: true })
    writeFileSync(
      agConfig,
      JSON.stringify({
        mcpServers: {
          rattorney: { command: "rattorney", args: ["mcp"] },
          "ag-extra": { command: "extra", args: [] },
        },
      }),
      "utf8",
    )

    deepStrictEqual(
      await createHookToolHost("claude-code", { fallbackDirectory: home, env }).listMcpServers?.(),
      ["claude-extra", "rattorney"],
    )
    deepStrictEqual(
      await createHookToolHost("codex", { fallbackDirectory: home, env }).listMcpServers?.(),
      ["codex-extra", "rattorney"],
    )
    deepStrictEqual(
      await createHookToolHost("antigravity", { fallbackDirectory: home, env }).listMcpServers?.(),
      ["ag-extra", "rattorney"],
    )

    // Missing or unreadable configs resolve to an empty server list without throwing.
    const emptyHome = mkdtempSync(join(tmpdir(), "host-empty-mcp-"))
    try {
      const emptyEnv: NodeJS.ProcessEnv = { HOME: emptyHome, CODEX_HOME: join(emptyHome, ".codex") }
      for (const ide of HOOK_IDES) {
        deepStrictEqual(
          await createHookToolHost(ide, { fallbackDirectory: emptyHome, env: emptyEnv }).listMcpServers?.(),
          [],
        )
      }
    } finally {
      rmSync(emptyHome, { recursive: true, force: true })
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("runHook attaches the IDE host to tools across Claude Code, Codex, and Antigravity (SRQ-AIA-018)", async () => {
  const cases = [
    {
      ide: "claude-code" as const,
      adapter: createClaudeCodeAdapter(),
      payload: readClaudeCodePayload("prompt.json"),
    },
    {
      ide: "codex" as const,
      adapter: createCodexAdapter({}),
      payload: readCodexPayload("0.177.4", "prompt.json"),
    },
    {
      ide: "antigravity" as const,
      adapter: createAntigravityAdapter(),
      payload: readAntigravityPayload("session-start.json"),
    },
  ]

  for (const item of cases) {
    const attached: ToolHost[] = []
    const tool: Tool = {
      id: "host-probe",
      attach: (host) => {
        attached.push(host)
      },
      handle: () => [],
    }
    const host = createHookToolHost(item.ide, {
      fallbackDirectory: "/workspace/project",
      resolveWorktree: () => undefined,
    })

    await runHook({
      adapter: item.adapter,
      tools: [tool],
      payload: item.payload,
      host,
      logger: createInterfaceLogger({ console: false }),
    })

    equal(attached.length, 1, `${item.ide} attaches host to tool`)
    equal(attached[0].ide, item.ide)
    equal(await attached[0].resolveSessionDirectory("ses_any"), "/workspace/project")
  }
})

test("warm hook daemon attaches IDE host with directory and MCP servers for Claude Code, Codex, and Antigravity (SRQ-AIA-018)", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "host-daemon-multi-ide-"))
  try {
    const home = join(sandbox, "home")
    const codexHome = join(home, ".codex")
    const configDir = join(home, ".config", "cmoniq")
    const toolsFile = join(configDir, "cmoniq-tools.json")
    const probeModule = join(sandbox, "host-probe-tool.mjs")
    mkdirSync(configDir, { recursive: true })
    mkdirSync(codexHome, { recursive: true })
    mkdirSync(join(home, ".gemini", "config"), { recursive: true })

    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { "claude-mcp": { type: "stdio", command: "c", args: [] } } }),
      "utf8",
    )
    writeFileSync(
      join(codexHome, "config.toml"),
      '[mcp_servers.codex_mcp]\ncommand = "c"\n',
      "utf8",
    )
    writeFileSync(
      join(home, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "ag-mcp": { command: "c", args: [] } } }),
      "utf8",
    )

    writeFileSync(
      probeModule,
      [
        "export function createHostProbeTool() {",
        "  let attachedHost",
        "  return {",
        '    id: "host-probe",',
        "    attach(host) { attachedHost = host },",
        "    async handle(event) {",
        "      if (!attachedHost) return []",
        "      const dir = await attachedHost.resolveSessionDirectory(event.sessionId)",
        "      const servers = await attachedHost.listMcpServers?.()",
        '      return [{ kind: "say", text: JSON.stringify({ ide: attachedHost.ide, dir, servers }) }]',
        "    },",
        "  }",
        "}",
      ].join("\n"),
      "utf8",
    )

    writeFileSync(
      toolsFile,
      JSON.stringify({
        version: 1,
        tools: {
          "host-probe": {
            enabled: true,
            ideHooks: [{ id: "host-probe", entry: probeModule, create: "createHostProbeTool" }],
          },
        },
      }),
      "utf8",
    )

    const env: NodeJS.ProcessEnv = {
      HOME: home,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      CMONIQ_TOOLS_FILE: toolsFile,
    }
    const modulePath = join(process.cwd(), "dist", "src", "index.js")
    const moduleUrl = pathToFileURL(modulePath).href

    const daemonCases = [
      {
        ide: "claude-code" as const,
        factory: "createClaudeCodeAdapter",
        payload: readClaudeCodePayload("prompt.json"),
        expectedServer: "claude-mcp",
        extractText: (stdout: string) =>
          (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } })
            .hookSpecificOutput.additionalContext,
      },
      {
        ide: "codex" as const,
        factory: "createCodexAdapter",
        payload: readCodexPayload("0.177.4", "prompt.json"),
        expectedServer: "codex_mcp",
        extractText: (stdout: string) =>
          (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } })
            .hookSpecificOutput.additionalContext,
      },
      {
        ide: "antigravity" as const,
        factory: "createAntigravityAdapter",
        payload: readAntigravityPayload("session-start.json"),
        expectedServer: "ag-mcp",
        extractText: (stdout: string) =>
          (
            JSON.parse(stdout) as {
              injectSteps: Array<{ systemMessage: { systemMessage: string } }>
            }
          ).injectSteps[0].systemMessage.systemMessage,
      },
    ]

    for (const item of daemonCases) {
      const socketPath = join(sandbox, `${item.ide}.sock`)
      const daemon = await startHookDaemon({
        socketPath,
        modulePath,
        adapterFactory: item.factory,
        env,
        idleTimeoutMs: 10_000,
      })
      try {
        const outcome = await sendHookToDaemon(socketPath, {
          protocol: HOOK_DAEMON_PROTOCOL_VERSION,
          adapterFactory: item.factory,
          moduleUrl,
          payload: item.payload,
          cwd: sandbox,
          clientPid: process.pid,
          clientPpid: process.ppid,
          env,
        })
        equal(outcome.status, "answered", `${item.ide} daemon answered`)
        if (outcome.status === "answered") {
          const observed = JSON.parse(item.extractText(outcome.stdout)) as {
            ide: string
            dir: string
            servers: string[]
          }
          equal(observed.ide, item.ide)
          equal(observed.dir, sandbox)
          deepStrictEqual(observed.servers, [item.expectedServer])
        }
      } finally {
        await daemon.stop()
      }
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})
