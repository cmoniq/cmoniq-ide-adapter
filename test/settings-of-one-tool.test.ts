import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { cmoniqToolsPath, upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { approvedEntries } from "../src/settings/agent-settings.js"
import { antigravityFiles } from "../src/settings/antigravity.js"
import { claudeCodeFile } from "../src/settings/claude-code.js"
import { codexFiles } from "../src/settings/codex.js"
import { allowToolPermissions, hasToolPermissions, withdrawToolPermissions } from "../src/settings/tool-permissions.js"

test("a tool that sets itself up gets its own permissions and no others, and takes only those back", (t) => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-one-tool-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") }
  for (const tool of ["mine", "other"]) {
    upsertCmoniqToolEntry(cmoniqToolsPath(env), tool, { package: tool, agentPermissions: [{ kind: "mcp", resource: `${tool}/read`, effect: "allow" }] })
  }
  mkdirSync(join(home, ".claude"))
  writeFileSync(claudeCodeFile(env), JSON.stringify({ theme: "dark", permissions: { allow: ["Bash(ls)"] } }))
  const ides = ["claude-code", "antigravity"] as const
  const allowed = (): unknown => (JSON.parse(readFileSync(claudeCodeFile(env), "utf8")) as { permissions: { allow: string[] } }).permissions.allow

  for (const ide of ides) assert.equal(hasToolPermissions("mine", ide, env), false)
  allowToolPermissions("mine", ides, env)
  allowToolPermissions("mine", ides, env)
  for (const ide of ides) assert.equal(hasToolPermissions("mine", ide, env), true)
  assert.deepEqual(allowed(), ["Bash(ls)", "mcp__mine__read"])
  assert.deepEqual(approvedEntries(env).map(({ resource }) => resource), ["mine/read"])

  withdrawToolPermissions("mine", ides, env)
  for (const ide of ides) assert.equal(hasToolPermissions("mine", ide, env), false)
  assert.deepEqual(allowed(), ["Bash(ls)"])
  assert.deepEqual(approvedEntries(env), [])

  const before = readFileSync(claudeCodeFile(env), "utf8")
  withdrawToolPermissions("unknown", ides, env)
  assert.equal(readFileSync(claudeCodeFile(env), "utf8"), before, "a tool that asked for nothing changes nothing")
})

test("without HOME, as usual on Windows, the settings are looked for in the home of the user", () => {
  for (const path of [claudeCodeFile({}), codexFiles({}).config, antigravityFiles({}).cli]) assert.ok(path.startsWith(homedir()), path)
})
