import assert from "node:assert/strict"
import test from "node:test"
import { execSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  ANTIGRAVITY_SUBAGENT_HOOK_KEY,
  antigravityHooksDrift,
  antigravitySubagentHook,
  mergeAntigravityHooksFile,
} from "../src/settings/antigravity-subagent-hook.js"
import { runCli } from "../src/cli.js"

interface HookShape {
  PreToolUse: { matcher: string; hooks: { type: string; command: string; timeout: number }[] }[]
}

function runHookCommand(command: string, payload: unknown): { decision: string; reason?: string } {
  const stdout = execSync(command, {
    input: JSON.stringify(payload),
    encoding: "utf8",
  })
  return JSON.parse(stdout) as { decision: string; reason?: string }
}

test("subagent deny-all with image-generator allow emits a PreToolUse hook that allows only image-generator", () => {
  const entries = [
    { kind: "subagent" as const, resource: "*", effect: "deny" as const },
    { kind: "subagent" as const, resource: "image-generator", effect: "allow" as const },
  ]
  const hook = antigravitySubagentHook(entries) as unknown as HookShape
  assert.ok(hook)
  const command = hook.PreToolUse[0]!.hooks[0]!.command

  assert.deepEqual(
    runHookCommand(command, {
      toolCall: { name: "invoke_subagent", args: { TypeName: "image-generator" } },
    }),
    { decision: "allow" },
  )

  const deniedResearch = runHookCommand(command, {
    toolCall: { name: "invoke_subagent", args: { TypeName: "research" } },
  })
  assert.equal(deniedResearch.decision, "deny")
  assert.match(deniedResearch.reason ?? "", /block-subagents/)

  const deniedDefine = runHookCommand(command, {
    toolCall: { name: "define_subagent", args: { Name: "helper" } },
  })
  assert.equal(deniedDefine.decision, "deny")

  const deniedNullArgs = runHookCommand(command, {
    toolCall: { name: "invoke_subagent", args: null },
  })
  assert.equal(deniedNullArgs.decision, "deny")

  const deniedBrowserTool = runHookCommand(command, {
    toolCall: { name: "browser_subagent", args: {} },
  })
  assert.equal(deniedBrowserTool.decision, "deny")
})

test("subagent browser allow permits CLI TypeName=browser and desktop browser_subagent tools on POSIX and Windows WSL", () => {
  const entries = [
    { kind: "subagent" as const, resource: "*", effect: "deny" as const },
    { kind: "subagent" as const, resource: "browser", effect: "allow" as const },
    { kind: "subagent" as const, resource: "image-generator", effect: "allow" as const },
  ]
  const posixHook = antigravitySubagentHook(entries) as unknown as HookShape
  assert.ok(posixHook)
  const posixCommand = posixHook.PreToolUse[0]!.hooks[0]!.command

  for (const payload of [
    { toolCall: { name: "invoke_subagent", args: { TypeName: "browser" } } },
    { toolCall: { name: "invoke_subagent", args: { TypeName: "image-generator" } } },
    { toolCall: { name: "browser_subagent", args: { Task: "check page" } } },
    { toolCall: { name: "invoke_browser_subagent", args: { Task: "check page" } } },
  ]) {
    assert.deepEqual(runHookCommand(posixCommand, payload), { decision: "allow" })
  }
  for (const payload of [
    { toolCall: { name: "invoke_subagent", args: { TypeName: "research" } } },
    { toolCall: { name: "invoke_subagent", args: { TypeName: "self" } } },
    { toolCall: { name: "define_subagent", args: { Name: "browser" } } },
  ]) {
    assert.equal(runHookCommand(posixCommand, payload).decision, "deny")
  }

  const winHook = antigravitySubagentHook(entries, { windowsDistro: "Ubuntu" }) as unknown as HookShape
  assert.ok(winHook)
  const winCommand = winHook.PreToolUse[0]!.hooks[0]!.command
  assert.match(winCommand, /^wsl\.exe -d Ubuntu -e python3 -c "[^"%]+?"$/)
  const innerScript = winCommand.slice('wsl.exe -d Ubuntu -e python3 -c "'.length, -1)
  assert.deepEqual(
    runHookCommand(`python3 -c "${innerScript}"`, {
      toolCall: { name: "invoke_subagent", args: { TypeName: "browser" } },
    }),
    { decision: "allow" },
  )
  assert.deepEqual(
    runHookCommand(`python3 -c "${innerScript}"`, {
      toolCall: { name: "browser_subagent", args: {} },
    }),
    { decision: "allow" },
  )
  assert.equal(
    runHookCommand(`python3 -c "${innerScript}"`, {
      toolCall: { name: "invoke_subagent", args: { TypeName: "research" } },
    }).decision,
    "deny",
  )

  const denyBrowserOnly = antigravitySubagentHook([
    { kind: "subagent" as const, resource: "browser", effect: "deny" as const },
  ]) as unknown as HookShape
  assert.ok(denyBrowserOnly)
  const denyBrowserCmd = denyBrowserOnly.PreToolUse[0]!.hooks[0]!.command
  assert.equal(
    runHookCommand(denyBrowserCmd, { toolCall: { name: "invoke_subagent", args: { TypeName: "browser" } } }).decision,
    "deny",
  )
  assert.equal(
    runHookCommand(denyBrowserCmd, { toolCall: { name: "browser_subagent", args: {} } }).decision,
    "deny",
  )
  assert.deepEqual(
    runHookCommand(denyBrowserCmd, { toolCall: { name: "invoke_subagent", args: { TypeName: "research" } } }),
    { decision: "allow" },
  )
})

test("Windows WSL bridge emits a cmd-safe wsl.exe python3 filter command with no inner double quotes or percent signs", () => {
  const entries = [
    { kind: "subagent" as const, resource: "*", effect: "deny" as const },
    { kind: "subagent" as const, resource: "image-generator", effect: "allow" as const },
  ]
  const hook = antigravitySubagentHook(entries, { windowsDistro: "Ubuntu" }) as unknown as HookShape
  assert.ok(hook)
  const command = hook.PreToolUse[0]!.hooks[0]!.command
  assert.match(command, /^wsl\.exe -d Ubuntu -e python3 -c "[^"%]+?"$/)
  const innerScript = command.slice('wsl.exe -d Ubuntu -e python3 -c "'.length, -1)
  assert.deepEqual(
    runHookCommand(`python3 -c "${innerScript}"`, {
      toolCall: { name: "invoke_subagent", args: { TypeName: "image-generator" } },
    }),
    { decision: "allow" },
  )
  assert.equal(
    runHookCommand(`python3 -c "${innerScript}"`, {
      toolCall: { name: "invoke_subagent", args: { TypeName: "research" } },
    }).decision,
    "deny",
  )
})

test("mergeAntigravityHooksFile writes block-subagents while preserving other hooks and retires cleanly", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-hooks-"))
  try {
    const path = join(home, ".gemini", "config", "hooks.json")
    mkdirSync(join(home, ".gemini", "config"), { recursive: true })
    writeFileSync(path, JSON.stringify({ impeccable: { Stop: [] } }, null, 2), "utf8")

    const entries = [
      { kind: "subagent" as const, resource: "*", effect: "deny" as const },
      { kind: "subagent" as const, resource: "image-generator", effect: "allow" as const },
    ]
    assert.deepEqual(antigravityHooksDrift(path, entries), [ANTIGRAVITY_SUBAGENT_HOOK_KEY])

    const wrote = mergeAntigravityHooksFile(path, entries, [])
    assert.equal(wrote.action, "written")
    assert.deepEqual(antigravityHooksDrift(path, entries), [])

    const doc = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    assert.deepEqual(doc["impeccable"], { Stop: [] }, "unmanaged hooks stay untouched")
    assert.ok(doc[ANTIGRAVITY_SUBAGENT_HOOK_KEY])

    const again = mergeAntigravityHooksFile(path, entries, entries)
    assert.equal(again.action, "unchanged")

    const retired = mergeAntigravityHooksFile(path, [], entries)
    assert.equal(retired.action, "removed")
    const afterRetire = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    assert.equal(afterRetire[ANTIGRAVITY_SUBAGENT_HOOK_KEY], undefined)
    assert.deepEqual(afterRetire["impeccable"], { Stop: [] })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("settings approve rolls out subagent rules to Antigravity hooks.json without leaking into settings.json", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-subagent-approve-"))
  try {
    const configDir = join(home, ".config", "cmoniq")
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      join(configDir, "agent-settings.json"),
      JSON.stringify({
        entries: [
          { kind: "command", resource: "*", effect: "allow" },
          { kind: "subagent", resource: "*", effect: "deny" },
          { kind: "subagent", resource: "image-generator", effect: "allow" },
        ],
      }),
      "utf8",
    )

    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") }
    assert.equal(runCli(["settings", "plan"], env), 0)
    assert.equal(runCli(["settings", "approve"], env), 0)
    assert.equal(runCli(["settings", "status"], env), 0)

    const agySettings = JSON.parse(
      readFileSync(join(home, ".gemini", "antigravity-cli", "settings.json"), "utf8"),
    ) as { permissions: { allow: string[]; deny: string[] } }
    assert.deepEqual(agySettings.permissions.allow, ["command(*)"])
    assert.deepEqual(agySettings.permissions.deny, [])

    const hooksDoc = JSON.parse(
      readFileSync(join(home, ".gemini", "config", "hooks.json"), "utf8"),
    ) as Record<string, HookShape>
    const command = hooksDoc[ANTIGRAVITY_SUBAGENT_HOOK_KEY]!.PreToolUse[0]!.hooks[0]!.command
    assert.deepEqual(
      runHookCommand(command, { toolCall: { name: "invoke_subagent", args: { TypeName: "image-generator" } } }),
      { decision: "allow" },
    )
    assert.equal(
      runHookCommand(command, { toolCall: { name: "invoke_subagent", args: { TypeName: "self" } } }).decision,
      "deny",
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
