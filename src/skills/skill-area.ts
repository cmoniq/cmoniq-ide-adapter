/**
 * Where an agentic IDE reads the skills of the user.
 *
 * A skill is a folder with a `SKILL.md` in it, and every IDE reads the skills of the user from
 * one folder of its own. A tool that delivers its skills by itself writes into that folder and
 * nowhere else; the settings of the IDE are never touched.
 *
 * - OpenCode reads `skills/<name>/SKILL.md` in the folder of its configuration.
 * - Claude Code reads `~/.claude/skills/<name>/SKILL.md`.
 * - Antigravity reads `~/.gemini/config/skills/<name>/SKILL.md`, beside the folder of its plugins.
 * - Codex reads `~/.agents/skills/<name>/SKILL.md` - the folder of the user in its documentation
 *   (learn.chatgpt.com/codex/build-skills), not one under `~/.codex`.
 */
import { join } from "node:path"
import type { AgenticIde } from "../events.js"
import { opencodeConfigDir } from "../plugin-slot/opencode-plugin.js"
import { homeDir } from "../plugin-slot/slot-layout.js"

/** The folder an IDE reads the skills of the user from. */
export function skillAreaDir(ide: AgenticIde, env: NodeJS.ProcessEnv = process.env): string {
  switch (ide) {
    case "opencode":
      return join(opencodeConfigDir(env), "skills")
    case "claude-code":
      return join(homeDir(env), ".claude", "skills")
    case "antigravity":
      return join(homeDir(env), ".gemini", "config", "skills")
    case "codex":
      return join(homeDir(env), ".agents", "skills")
  }
}

/** The file of one skill in the skill folder of an IDE. */
export function skillFilePath(ide: AgenticIde, skillId: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(skillAreaDir(ide, env), skillId, "SKILL.md")
}
