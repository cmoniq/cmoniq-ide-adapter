import { strict as assert } from "node:assert"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { declaredSkills, packSkills } from "../src/pack/skills.js"

/**
 * The reader of a skill: it reads the file of a skill, or the folder of the skills, while the
 * plugin is repacked.
 *
 * The modes are the three ways a reader can be hurt by a pack:
 *
 * - `read` reads the file of the skill and says what it found - the checksum of the content and
 *   its length, so that a file that is half written is told apart from a complete one;
 * - `list` lists the folder of the skills and says which skill folders are broken;
 * - `hold` opens the file of the skill, waits, and reads it - the reader that keeps a file open
 *   across the pack.
 */
const READER = `import { createHash } from "node:crypto"
import { existsSync, openSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const [mode, target, rounds, delay] = process.argv.slice(2)
const count = Number(rounds ?? 100)
const wait = Number(delay ?? 0)

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function digest(text) {
  return createHash("sha1").update(text).digest("hex") + " " + text.length
}

if (mode === "hold") {
  const fd = openSync(target, "r")
  process.stdout.write("READY\\n")
  await new Promise((resolve) => {
    process.stdin.resume()
    process.stdin.once("end", resolve)
  })
  const text = readFileSync(fd, "utf8")
  process.stdout.write("HELD " + digest(text) + "\\n")
} else {
  for (let round = 0; round < count; round++) {
    if (mode === "read") {
      try {
        process.stdout.write("READ " + digest(readFileSync(target, "utf8")) + "\\n")
      } catch (err) {
        process.stdout.write("MISSING " + (err.code ?? "ERROR") + "\\n")
      }
    } else {
      const entries = existsSync(target) ? readdirSync(target, { withFileTypes: true }) : []
      const folders = entries
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) => {
          try {
            return [entry.name + "=" + readdirSync(join(target, entry.name)).length]
          } catch (err) {
            if (err.code === "ENOENT") return []
            throw err
          }
        })
      process.stdout.write("LIST " + folders.join(",") + "\\n")
    }
    if (wait > 0) await sleep(wait)
  }
}
`

/** The name of the skill of the test. */
const SKILL = "the-skill"

/**
 * The content of a version of the skill of the test.
 *
 * The skill is big enough that a copy of it takes a while: a pack that copies the skills into
 * the folder of the skills leaves a window in that time, and the reader of the test falls into
 * it.
 */
function version(round: number): string {
  const filler = `${round}`.repeat(64 * 1024)
  return `# the skill of the plugin, version ${round}\n${filler}\n`
}

/** The checksum and the length of a version of the skill of the test. */
function fingerprint(content: string): string {
  return `${createHash("sha1").update(content).digest("hex")} ${content.length}`
}

/** The folder of the plugin of the test. */
function pluginDirOf(dir: string): string {
  return join(dir, "plugin")
}

/** The folder the skill of the test is built in. */
function sourceDirOf(dir: string): string {
  return join(dir, "source", SKILL)
}

/** Writes a version of the skill into the folder it is built in. */
function writeVersion(dir: string, round: number): void {
  const source = sourceDirOf(dir)
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, "SKILL.md"), version(round))
}

/** The skills the plugin of the test carries. */
function skillsOf(dir: string): { name: string; source: string }[] {
  return [{ name: SKILL, source: sourceDirOf(dir) }]
}

/** The file of the skill of the plugin of the test. */
function skillFileOf(dir: string): string {
  return join(pluginDirOf(dir), "skills", SKILL, "SKILL.md")
}

test("a reader of a skill of a plugin that is repacked finds the skill complete", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-"))
  const pluginDir = pluginDirOf(dir)
  const reader = join(dir, "reader.mjs")
  writeFileSync(reader, READER)
  writeVersion(dir, 1)
  packSkills({ pluginDir, skills: skillsOf(dir) })

  // The reader reads the file of the skill while the plugin is repacked: every read has to
  // find a complete skill - the one in place or the new one.
  const reading = spawnReader([reader, "read", skillFileOf(dir), "400", "0"])
  await reading.waitFor("READ ")
  const known = new Set([fingerprint(version(1))])
  for (let round = 2; round <= 6; round++) {
    writeVersion(dir, round)
    known.add(fingerprint(version(round)))
    packSkills({ pluginDir, skills: skillsOf(dir) })
    await sleep(30)
  }
  const { stdout } = await reading.done

  const lines = stdout.trim().split("\n").filter(Boolean)
  assert.ok(lines.length > 100, `the reader read too little to tell: ${lines.length} reads`)
  for (const line of lines) {
    assert.ok(line.startsWith("READ "), `the reader did not find the skill: ${line}`)
    const content = line.slice("READ ".length)
    assert.ok(known.has(content), `the reader found a skill that is half written: ${content}`)
  }

  // The skill in place is the last version, and the folder of the skills is still there.
  assert.equal(
    readFileSync(skillFileOf(dir), "utf8"),
    version(6),
    "the skill in place is not the version that was packed last",
  )
  assert.ok(
    readdirSync(join(pluginDir, "skills")).includes(SKILL),
    "the skill is not in the folder of the skills",
  )

  rmSync(dir, { recursive: true, force: true })
})

test("the packing that removed the folder of the skills left a reader without a skill", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-legacy-"))
  const pluginDir = pluginDirOf(dir)
  const reader = join(dir, "reader.mjs")
  writeFileSync(reader, READER)
  writeVersion(dir, 1)
  packSkills({ pluginDir, skills: skillsOf(dir) })

  // The packing of an earlier version of the pack script: the folder of the skills is removed
  // and the skills are copied into it again, so a reader that reads in between finds no skill.
  const reading = spawnReader([reader, "read", skillFileOf(dir), "100", "5"])
  await reading.waitFor("READ ")
  rmSync(join(pluginDir, "skills"), { recursive: true, force: true })
  await reading.waitFor("MISSING ENOENT")
  packSkills({ pluginDir, skills: skillsOf(dir) })
  const { stdout } = await reading.done

  assert.ok(
    stdout.includes("MISSING ENOENT"),
    `the reader should have found the gap of the old packing: ${stdout}`,
  )

  rmSync(dir, { recursive: true, force: true })
})

test("the skills of an older pack are removed in one step", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-leftover-"))
  const pluginDir = pluginDirOf(dir)
  const reader = join(dir, "reader.mjs")
  writeFileSync(reader, READER)
  writeVersion(dir, 1)

  // The leftover of an earlier pack: a skill the program no longer carries, with the files it
  // had - many of them, so that a removal file by file takes long enough to be seen.
  const leftover = join(pluginDir, "skills", "the-skill-of-an-older-pack")
  mkdirSync(leftover, { recursive: true })
  writeFileSync(join(leftover, "SKILL.md"), "# the skill of an older pack\n")
  for (let index = 0; index < 400; index++) {
    writeFileSync(join(leftover, `reference-${index}.md`), `# reference ${index}\n`)
  }

  // The reader lists the folder of the skills while the leftover is removed: it must never find
  // a skill folder that lost a file - a skill that is half removed.
  const listing = spawnReader([
    reader,
    "list",
    join(pluginDir, "skills"),
    "200",
    "0",
  ])
  await listing.waitFor("LIST ")
  packSkills({ pluginDir, skills: [] })
  const { stdout } = await listing.done

  const lines = stdout.trim().split("\n").filter(Boolean)
  assert.ok(lines.length > 100, `the reader listed too little to tell: ${lines.length} reads`)
  for (const line of lines) {
    const folders = line.slice("LIST ".length)
    if (folders === "") continue
    for (const folder of folders.split(",")) {
      const entries = Number(folder.slice(folder.indexOf("=") + 1))
      assert.equal(
        entries,
        401,
        `the reader found a skill folder that lost a file: ${folder}`,
      )
    }
  }
  assert.ok(
    !readdirSync(join(pluginDir, "skills")).includes("the-skill-of-an-older-pack"),
    "the leftover of the older pack is still there",
  )

  rmSync(dir, { recursive: true, force: true })
})

test("a reader that holds the file of a skill keeps it complete when the skill is removed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-held-"))
  const pluginDir = pluginDirOf(dir)
  const reader = join(dir, "reader.mjs")
  writeFileSync(reader, READER)
  writeVersion(dir, 1)
  packSkills({ pluginDir, skills: skillsOf(dir) })

  // The reader opens the file of the skill and signals READY before the pack removes it:
  // the skill is gone from the plugin, but the reader keeps the file it opened.
  const holding = spawnReader([reader, "hold", skillFileOf(dir), "1", "0"])
  await holding.waitFor("READY\n")
  packSkills({ pluginDir, skills: [] })
  holding.endInput()
  const { stdout } = await holding.done

  assert.ok(
    stdout.includes(fingerprint(version(1))),
    `the reader did not keep the skill it held: ${stdout}`,
  )
  assert.ok(
    !readdirSync(join(pluginDir, "skills")).includes(SKILL),
    "the skill is still in the folder of the skills",
  )

  rmSync(dir, { recursive: true, force: true })
})

test("a program without a declaration carries no skills", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-declaration-"))
  assert.deepEqual(declaredSkills(join(dir, "antigravity"), dir), [])

  rmSync(dir, { recursive: true, force: true })
})

test("a program declares the skills it carries", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-declared-"))
  const programDir = join(dir, "programs", "antigravity")
  mkdirSync(programDir, { recursive: true })
  writeFileSync(
    join(programDir, "skills.json"),
    `${JSON.stringify({ skills: [{ name: "the-skill", source: "skills/the-skill" }] })}\n`,
  )

  assert.deepEqual(declaredSkills(programDir, dir), [
    { name: "the-skill", source: join(dir, "skills", "the-skill") },
  ])

  rmSync(dir, { recursive: true, force: true })
})

test("a declaration that names no skill is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-broken-"))
  const programDir = join(dir, "programs", "antigravity")
  mkdirSync(programDir, { recursive: true })
  writeFileSync(
    join(programDir, "skills.json"),
    `${JSON.stringify({ skills: [{ name: "the-skill" }] })}\n`,
  )

  assert.throws(() => declaredSkills(programDir, dir), /names no skill/)

  rmSync(dir, { recursive: true, force: true })
})

test("a skill that carries folders below it is placed whole", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-skills-nested-"))
  const pluginDir = pluginDirOf(dir)
  const source = sourceDirOf(dir)
  mkdirSync(join(source, "references", "deep"), { recursive: true })
  writeFileSync(join(source, "SKILL.md"), "# the skill of the plugin\n")
  writeFileSync(join(source, "references", "one.md"), "# one\n")
  writeFileSync(join(source, "references", "deep", "note.md"), "# note\n")
  packSkills({ pluginDir, skills: skillsOf(dir) })

  // The second version of the skill carries another reference and no longer the first one.
  rmSync(join(source, "references", "one.md"))
  writeFileSync(join(source, "references", "two.md"), "# two\n")
  packSkills({ pluginDir, skills: skillsOf(dir) })

  const placed = join(pluginDir, "skills", SKILL)
  assert.equal(
    readFileSync(join(placed, "SKILL.md"), "utf8"),
    "# the skill of the plugin\n",
    "the skill is not the version that was packed last",
  )
  assert.equal(
    readFileSync(join(placed, "references", "two.md"), "utf8"),
    "# two\n",
    "the new reference is not in place",
  )
  assert.equal(
    readFileSync(join(placed, "references", "deep", "note.md"), "utf8"),
    "# note\n",
    "the note below the references is not in place",
  )
  assert.ok(
    !existsSync(join(placed, "references", "one.md")),
    "the reference of the older version is still in place",
  )

  rmSync(dir, { recursive: true, force: true })
})

/** Spawns the reader script with marker waits on stdout and clean stdin release. */
function spawnReader(args: readonly string[]): {
  waitFor: (marker: string) => Promise<void>
  endInput: () => void
  done: Promise<{ stdout: string; stderr: string }>
} {
  const child = spawn(process.execPath, [...args], { stdio: ["pipe", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  const waiters: { marker: string; resolve: () => void; reject: (err: Error) => void }[] = []
  const flush = (): void => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (stdout.includes(waiters[i].marker)) waiters.splice(i, 1)[0].resolve()
    }
  }
  const failAll = (err: Error): void => {
    while (waiters.length > 0) waiters.pop()!.reject(err)
  }
  const done = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
      flush()
    })
    child.stderr.on("data", (chunk: string) => { stderr += chunk })
    child.on("error", (err) => { failAll(err); reject(err) })
    child.on("close", (code) => {
      if (code !== 0) {
        const err = new Error(`reader exited with code ${code}: ${stderr || stdout}`)
        failAll(err)
        reject(err)
        return
      }
      failAll(new Error(`reader exited before expected output: ${stderr || stdout}`))
      resolve({ stdout, stderr })
    })
  })
  return {
    waitFor: (marker) => stdout.includes(marker)
      ? Promise.resolve()
      : new Promise((resolve, reject) => { waiters.push({ marker, resolve, reject }) }),
    endInput: () => { child.stdin.end() },
    done,
  }
}

/** Waits for the given number of milliseconds. */
function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}
