/**
 * Pack the plugin of an agentic IDE so that it runs on a machine that has only Node.
 *
 * An installed plugin carries `@cmoniq/cmoniq-ide-adapter` and `@cmoniq/cmoniq-logging` (with
 * redaction rules) in `runtime/node_modules`. Individual tools (`rizzstructions`, `rattorney`,
 * etc.) are registered independently in `~/.config/cmoniq/cmoniq-tools.json` and are never
 * bundled into this plugin.
 *
 * The runtime is not rewritten in place. The packages are built in a version folder beside
 * the one in place, and the link that names them is moved onto the new version in one step.
 * A hook that starts while the runtime is repacked therefore finds a complete runtime - the
 * version in place or the new one - and never one whose redaction rules are missing.
 *
 * The skills of the plugin are not rewritten in place either. The folder of the skills stays
 * where it is, and every file of a skill is moved onto the file it replaces, so a reader that
 * starts while the plugin is repacked finds a complete skill. A program that carries skills of
 * its own declares them in `programs/<program>/skills.json`; the skills of an older pack, which
 * the program no longer carries, are removed in one step each.
 *
 * Usage: `node scripts/pack_plugin.mjs <program>` (the packages are built first).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
/** The root of the repository: the paths a program declares its skills with are relative to it. */
const repoRoot = resolve(root, "..", "..")
const program = process.argv[2]

if (!program) {
  console.error("pack_plugin: the program is missing - usage: node scripts/pack_plugin.mjs <program>")
  process.exit(1)
}

const plugin = join(root, "programs", program)
const runtime = join(plugin, "runtime")

/** The manifest of the plugin: Claude Code keeps it in its own folder, Antigravity in the root. */
const MANIFESTS = [join(plugin, ".claude-plugin", "plugin.json"), join(plugin, "plugin.json")]
const manifestPath = MANIFESTS.find((candidate) => existsSync(candidate))

if (!manifestPath) {
  console.error(`pack_plugin: no plugin manifest in ${plugin}`)
  process.exit(1)
}

/** The packages every plugin of the interface needs. */
const PACKAGES = [
  {
    name: "@cmoniq/cmoniq-ide-adapter",
    built: join(root, "dist", "src"),
    manifest: join(root, "package.json"),
  },
  {
    name: "@cmoniq/cmoniq-logging",
    built: join(root, "..", "cmon-logging", "dist", "src"),
    manifest: join(root, "..", "cmon-logging", "package.json"),
    // The redaction rules live in the shared redactor package (SRQ-RDC-001); without them
    // every log line of the packed runtime fails to redact.
    rules: join(root, "..", "redactor", "redact-rules.tsv"),
  },
]

for (const pack of PACKAGES) {
  if (!existsSync(pack.built)) {
    console.error(`pack_plugin: ${pack.built} not found - build the packages first`)
    process.exit(1)
  }
}

/**
 * Loads a module of the packing from the build of the interface.
 *
 * The build has to be there: the pack script runs after `npm run build`.
 */
async function loadPackModule(name) {
  const module = join(root, "dist", "src", "pack", `${name}.js`)
  if (!existsSync(module)) {
    console.error(`pack_plugin: ${module} is missing - build the packages first (npm run build)`)
    process.exit(1)
  }
  // connection: outside — the build of ide-adapter itself
  return import(pathToFileURL(module).href)
}

// The runtime is replaced in one step: the packages are built in a version folder beside the
// one in place, and the link that names them is moved onto the new version. A hook that
// starts during the pack finds a complete runtime - the version in place or the new one.
const { packRuntime } = await loadPackModule("runtime")
const version = packRuntime({ runtimeDir: runtime, packages: PACKAGES })

// The skills of the plugin are placed, never rewritten in place: the folder of the skills stays
// where it is, and every file of a skill is moved onto the file it replaces. A reader that
// starts during the pack finds a complete skill - the one in place or the new one - and never a
// folder that is half written. The skills of an older pack, which the program no longer carries,
// are removed in one step each.
const { declaredSkills, packSkills } = await loadPackModule("skills")
const skills = packSkills({
  pluginDir: plugin,
  skills: declaredSkills(join(root, "programs", program), repoRoot),
})

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
manifest.version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

process.stdout.write(
  `pack_plugin: the plugin of ${program} ${manifest.version} is packed with its runtime at ` +
    `programs/${program}/runtime (version ${version}) and ${skills.placed.length} skills ` +
    `(${skills.removed.length} removed)\n`,
)
