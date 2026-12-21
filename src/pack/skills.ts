/**
 * The skills of a plugin: the folders a CLI of an agentic IDE reads a skill from.
 *
 * The skills are placed, never rewritten in place. A reader that starts while the plugin is
 * repacked finds a complete skill - the one in place or the new one - and never a skill that is
 * missing or a file that is half written.
 *
 * The runtime of a plugin could be replaced with one rename, because a link names it and the
 * reader follows the link. The skills cannot use that: the CLI of Antigravity reads the skills of
 * a plugin from the plugin folder and does not follow a symlink out of it, and a real folder
 * cannot be renamed over another real folder in Linux - `rename` over a non-empty directory
 * fails. The window is closed anyway: the folder of the skills stays where it is, and every file
 * of a skill is moved onto the file it replaces. A rename of a file over a file is atomic, so the
 * path of the skill names a complete file at every moment of the pack.
 *
 * The skills a program no longer carries - the leftovers of an earlier pack - are removed in one
 * step: the folder of the skill is renamed out of the way and deleted afterwards. A reader that
 * opened a file of the skill keeps it complete; a reader that opens the path after the rename
 * finds no skill, which is what the removal means.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"

/** The name of the folder that holds the skills of a plugin. */
export const SKILLS_FOLDER = "skills"

/** The name of the file in which a program declares the skills it carries. */
export const SKILLS_DECLARATION = "skills.json"

/** The name of the folder that holds the build of a skill while it is placed. */
const BUILD_FOLDER = ".skills-build"

/** A skill of a plugin: its name and the folder it comes from. */
export interface PackedSkill {
  /** The name the skill carries in the plugin. */
  readonly name: string
  /** The folder the skill comes from. */
  readonly source: string
}

/** What the packing of the skills needs. */
export interface PackSkillsOptions {
  /** The folder of the plugin that holds the skills. */
  readonly pluginDir: string
  /** The skills the plugin carries. */
  readonly skills: readonly PackedSkill[]
}

/** What the packing of the skills did. */
export interface PackSkillsResult {
  /** The names of the skills that are in place. */
  readonly placed: readonly string[]
  /** The names of the skills that were removed. */
  readonly removed: readonly string[]
}

/**
 * The skills a program declares.
 *
 * A program that carries skills of its own declares them in `programs/<program>/skills.json`:
 * every entry names the skill and the folder it comes from, relative to the root of the
 * repository. A program without that file carries no skills - the plugin of Antigravity has
 * carried none since the duplication of the skills of the harness was removed (t-047f37).
 */
export function declaredSkills(programDir: string, repoRoot: string): PackedSkill[] {
  const declaration = join(programDir, SKILLS_DECLARATION)
  if (!existsSync(declaration)) return []
  const parsed = JSON.parse(readFileSync(declaration, "utf8")) as {
    skills?: { name?: string; source?: string }[]
  }
  const skills = parsed.skills ?? []
  return skills.map((skill) => {
    if (!skill.name || !skill.source) {
      throw new Error(
        `ERROR: the skill ${JSON.stringify(skill)} in ${declaration} names no skill.\n` +
          `  A skill of a program carries its name and the folder it comes from.\n`,
      )
    }
    return { name: skill.name, source: resolve(repoRoot, skill.source) }
  })
}

/**
 * Packs the skills of a plugin.
 *
 * The skills in place are replaced one file at a time, and the skills that are gone are removed
 * in one step each, so a reader that starts during the pack finds a complete skill.
 */
export function packSkills(options: PackSkillsOptions): PackSkillsResult {
  const { pluginDir, skills } = options
  const skillsDir = join(pluginDir, SKILLS_FOLDER)
  const buildDir = join(pluginDir, BUILD_FOLDER)
  // The folder of the skills stays where it is: it is never renamed and never removed, so the
  // path of every skill resolves at every moment of the pack.
  mkdirSync(skillsDir, { recursive: true })
  rmSync(buildDir, { recursive: true, force: true })
  mkdirSync(buildDir, { recursive: true })

  const placed: string[] = []
  for (const skill of skills) {
    placeSkill(buildDir, skillsDir, skill)
    placed.push(skill.name)
  }

  const removed = removeLeftovers(skillsDir, buildDir, skills)

  rmSync(buildDir, { recursive: true, force: true })
  return { placed, removed }
}

/**
 * Places one skill in the folder of the skills.
 *
 * The skill is built beside the one in place. A skill that is new is moved into place in one
 * step; a skill that is in place keeps its folder and gets the files of the build, each of them
 * moved onto the file it replaces.
 */
function placeSkill(buildDir: string, skillsDir: string, skill: PackedSkill): void {
  if (!existsSync(skill.source)) {
    throw new Error(
      `ERROR: the skill ${skill.name} is missing in ${skill.source}.\n` +
        `  The skills of the plugin cannot be packed without it.\n`,
    )
  }
  const target = join(skillsDir, skill.name)
  const build = join(buildDir, skill.name)
  rmSync(build, { recursive: true, force: true })
  cpSync(skill.source, build, { recursive: true })
  const names = listTree(build)

  if (!existsSync(target)) {
    // The skill is new: the built folder is moved into place in one step, so the path of the
    // skill names a complete skill from the moment it appears.
    renameSync(build, target)
    return
  }
  if (!statSync(target).isDirectory()) {
    rmSync(target, { recursive: true, force: true })
    renameSync(build, target)
    return
  }

  for (const entry of readdirSync(build, { withFileTypes: true })) {
    moveEntry(join(build, entry.name), join(target, entry.name))
  }
  // The files the build does not have are the leftovers of an older version of the skill.
  for (const name of listTree(target)) {
    if (names.includes(name)) continue
    rmSync(join(target, name), { recursive: true, force: true })
  }
  rmSync(build, { recursive: true, force: true })
}

/**
 * Moves one entry of a build onto the entry it replaces.
 *
 * A file is moved onto the file it replaces: the rename is atomic, so a reader that opens the
 * file finds it complete. A folder that is new is moved into place in one step; a folder that is
 * in place is filled file by file.
 */
function moveEntry(from: string, to: string): void {
  const isFolder = statSync(from).isDirectory()
  if (isFolder) {
    if (existsSync(to) && !statSync(to).isDirectory()) {
      rmSync(to, { recursive: true, force: true })
    }
    if (!existsSync(to)) {
      mkdirSync(dirname(to), { recursive: true })
      renameSync(from, to)
      return
    }
    // The folder is in place: the entries below it are moved one by one.
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      moveEntry(join(from, entry.name), join(to, entry.name))
    }
    return
  }
  if (existsSync(to) && statSync(to).isDirectory()) {
    rmSync(to, { recursive: true, force: true })
  }
  mkdirSync(dirname(to), { recursive: true })
  renameSync(from, to)
}

/**
 * Removes the skills the program no longer carries.
 *
 * Every folder of a skill is renamed out of the way first and deleted afterwards: the skill
 * disappears from the plugin in one step, and a reader that opened a file of it keeps the file
 * complete.
 */
function removeLeftovers(
  skillsDir: string,
  buildDir: string,
  skills: readonly PackedSkill[],
): string[] {
  const kept = new Set(skills.map((skill) => skill.name))
  const removed: string[] = []
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || kept.has(entry.name)) continue
    const aside = join(buildDir, `removed-${entry.name}`)
    rmSync(aside, { recursive: true, force: true })
    renameSync(join(skillsDir, entry.name), aside)
    rmSync(aside, { recursive: true, force: true })
    removed.push(entry.name)
  }
  return removed
}

/** The names of the entries of a folder, with the names of the folders below it. */
function listTree(dir: string, prefix = ""): string[] {
  const names: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    names.push(name)
    if (entry.isDirectory()) names.push(...listTree(join(dir, entry.name), name))
  }
  return names
}
