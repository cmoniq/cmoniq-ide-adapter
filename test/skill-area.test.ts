import test from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { skillAreaDir, skillFilePath } from "../src/index.js"

const env = { HOME: "/home/someone", XDG_CONFIG_HOME: "/home/someone/.xdg" } as NodeJS.ProcessEnv

test("every IDE reads the skills of the user from a folder of its own", () => {
  assert.equal(skillAreaDir("opencode", env), join("/home/someone/.xdg", "opencode", "skills"))
  assert.equal(skillAreaDir("claude-code", env), join("/home/someone", ".claude", "skills"))
  assert.equal(skillAreaDir("antigravity", env), join("/home/someone", ".gemini", "config", "skills"))
})

test("OpenCode takes the skill folder from an explicit configuration folder", () => {
  assert.equal(skillAreaDir("opencode", { ...env, OPENCODE_CONFIG_DIR: "/etc/oc" }), join("/etc/oc", "skills"))
})

test("the file of a skill is the SKILL.md in the folder of the skill", () => {
  assert.equal(skillFilePath("claude-code", "use-rattorney", env), join("/home/someone", ".claude", "skills", "use-rattorney", "SKILL.md"))
})
