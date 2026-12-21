import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  antigravityWindowsBridgeFiles,
  installIdePlugin,
  normalizeWslPath,
  translateAntigravityPayload,
} from "../src/index.js"

test("normalizeWslPath converts WSL UNC and Windows drive paths on POSIX", () => {
  assert.equal(
    normalizeWslPath("\\\\wsl.localhost\\Ubuntu\\home\\dev\\project", "linux"),
    "/home/dev/project",
  )
  assert.equal(
    normalizeWslPath("//wsl.localhost/Ubuntu/home/dev/project", "linux"),
    "/home/dev/project",
  )
  assert.equal(
    normalizeWslPath("\\\\wsl$\\Ubuntu\\tmp\\file.ts", "linux"),
    "/tmp/file.ts",
  )
  assert.equal(
    normalizeWslPath("C:\\Users\\DevUser\\.gemini\\transcript.jsonl", "linux"),
    "/mnt/c/Users/DevUser/.gemini/transcript.jsonl",
  )
  assert.equal(normalizeWslPath("/home/dev/repo", "linux"), "/home/dev/repo")
  assert.equal(
    normalizeWslPath("\\\\wsl.localhost\\Ubuntu\\home\\dev", "win32"),
    "\\\\wsl.localhost\\Ubuntu\\home\\dev",
  )
})

test("translateAntigravityPayload normalizes UNC cwd and tool file paths", () => {
  const start = translateAntigravityPayload({
    hookEventName: "SessionStart",
    conversationId: "conv-wsl-1",
    cwd: "\\\\wsl.localhost\\Ubuntu\\home\\dev\\project",
  })
  assert.equal(start.ok, true)
  assert.equal(start.ok && start.event?.kind === "session.start" ? start.event.cwd : "", "/home/dev/project")

  const preTool = translateAntigravityPayload({
    hookEventName: "PreToolUse",
    conversationId: "conv-wsl-1",
    cwd: "\\\\wsl.localhost\\Ubuntu\\home\\dev\\project",
    toolCall: {
      name: "edit_file",
      args: { Path: "\\\\wsl.localhost\\Ubuntu\\home\\dev\\project\\AGENTS.md" },
    },
  })
  assert.equal(preTool.ok, true)
  if (preTool.ok && preTool.event?.kind === "tool.before") {
    assert.equal(preTool.event.cwd, "/home/dev/project")
    assert.equal(preTool.event.path, "/home/dev/project/AGENTS.md")
  }
})

test("antigravityWindowsBridgeFiles generates wsl.exe bridge and installIdePlugin writes it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-win-bridge-"))
  const wslHome = join(dir, "wsl-home")
  const winGeminiConfig = join(dir, "win-gemini-config")
  mkdirSync(join(wslHome, ".gemini", "config", "plugins"), { recursive: true })
  mkdirSync(winGeminiConfig, { recursive: true })
  const fakeModule = join(dir, "index.js")
  writeFileSync(fakeModule, "export {}\n", "utf8")

  try {
    const env: NodeJS.ProcessEnv = {
      HOME: wslHome,
      WSL_DISTRO_NAME: "Ubuntu",
      ANTIGRAVITY_WINDOWS_CONFIG_DIR: winGeminiConfig,
    }
    const bridgeFiles = antigravityWindowsBridgeFiles(env)
    assert.equal(bridgeFiles.length, 2)
    assert.match(bridgeFiles[1]!.content, /wsl\.exe -d Ubuntu -e bash -lc/)
    assert.match(bridgeFiles[1]!.content, /agentic-ide-hook\.mjs/)

    const res = installIdePlugin({ ides: ["antigravity"], modulePath: fakeModule, env })
    const winHooksPath = join(winGeminiConfig, "plugins", "cmoniq-ide-adapter", "hooks.json")
    const winManifestPath = join(winGeminiConfig, "plugins", "cmoniq-ide-adapter", "plugin.json")
    assert.equal(existsSync(winHooksPath), true)
    assert.equal(existsSync(winManifestPath), true)
    assert.equal(res.written.includes(winHooksPath), true)

    const wslHookScript = readFileSync(
      join(wslHome, ".gemini", "config", "plugins", "cmoniq-ide-adapter", "scripts", "agentic-ide-hook.mjs"),
      "utf8",
    )
    assert.match(wslHookScript, /normalizeWorkspacePath/)

    // Outside WSL (no env vars), bridge returns no files.
    assert.deepEqual(antigravityWindowsBridgeFiles({ HOME: wslHome }), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
