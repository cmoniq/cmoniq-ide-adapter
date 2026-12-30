import assert from "node:assert/strict"
import { test } from "node:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeSessionWorktreeLog } from "../src/tools/session-worktree/log.js"
import {
  abilityCatalogFile,
  clearFocus,
  discoverNativeIdeSkills,
  focusFile,
  focusIsStale,
  focusStateDir,
  focusWorkDescription,
  focusWorkOwner,
  formatFocusMenu,
  parseAbility,
  pruneStaleFocusFiles,
  readAbilityCatalog,
  readAbilityCatalogWithProfiles,
  readFocus,
  readFocusProfiles,
  resolveAbilityCatalog,
  resolveFocusInput,
  runFocusWork,
  unknownAbilities,
  writeAbilityCatalog,
  writeFocus,
} from "../src/work-focus/index.js"

/** The state directory of a test that must not touch the state of the machine. */
function stateDir(): string {
  return mkdtempSync(join(tmpdir(), "work-focus-"))
}

/**
 * The environment of a test that reads the catalog of rizzstructions.
 *
 * The registry of the machine decides which catalog the resolver reads, so the test names a
 * registry of its own: a test that reads the catalog of rizzstructions without naming the
 * registry reads the catalog of the machine that runs the test, and the machine is not the test.
 */
function rizzstructionsEnv(): { readonly env: NodeJS.ProcessEnv; readonly dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "work-focus-registry-"))
  const registryPath = join(dir, "cmoniq-tools.json")
  writeFileSync(
    registryPath,
    JSON.stringify({
      version: 1,
      tools: { rizzstructions: { package: "@cmoniq/cmoniq-rizzstructions", enabled: true } },
    }),
  )
  return {
    dir,
    env: {
      CMONIQ_WORK_FOCUS_STATE_DIR: join(dir, "work-focus"),
      CMONIQ_TOOLS_FILE: registryPath,
    } as NodeJS.ProcessEnv,
  }
}

/**
 * The environment of a test that must not read the catalog of rizzstructions.
 *
 * The registry names a file that is not there, so the resolver cannot find rizzstructions on
 * this machine either.
 */
function withoutRizzstructionsEnv(): { readonly env: NodeJS.ProcessEnv; readonly dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "work-focus-no-registry-"))
  return {
    dir,
    env: {
      CMONIQ_WORK_FOCUS_STATE_DIR: join(dir, "work-focus"),
      CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
      HOME: join(dir, "home"),
    } as NodeJS.ProcessEnv,
  }
}

test("an ability names its kind", () => {
  assert.deepEqual(parseAbility("domain:general-development"), {
    kind: "domain",
    id: "general-development",
  })
  assert.equal(parseAbility("nonsense"), undefined)
  assert.equal(parseAbility("domain:"), undefined)
})

test("a name that the catalog does not hold is unknown", () => {
  assert.deepEqual(unknownAbilities(["skill:a", "skill:b"], ["skill:a"]), ["skill:b"])
})

test("the tool sets the focus of the session", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  const outcome = runFocusWork(
    { abilities: ["domain:general-development", "skill:implement-features"], requests: ["r1"] },
    { session: "ses-1", validAbilities: ["domain:general-development", "skill:implement-features"], env, now: () => 42 },
  )
  assert.equal(outcome.ok, true)
  const focus = readFocus("ses-1", env)
  assert.deepEqual(focus?.abilities, ["domain:general-development", "skill:implement-features"])
  assert.deepEqual(focus?.requests, ["r1"])
  assert.equal(focus?.setAt, 42)
})

test("the tool refuses a name that does not exist", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  const outcome = runFocusWork(
    { abilities: ["domain:made-up"] },
    { session: "ses-2", validAbilities: ["domain:general-development"], env },
  )
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /domain:made-up/)
  assert.match(outcome.text, /The abilities that exist: domain:general-development/)
  assert.equal(readFocus("ses-2", env), undefined)
})

test("the tool needs the abilities", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  const outcome = runFocusWork({}, { session: "ses-3", validAbilities: [], env })
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /abilities/)
})

test("a focus without requests is not stale, one with closed requests is", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  runFocusWork(
    { abilities: ["skill:a"], requests: ["r1"] },
    { session: "ses-4", validAbilities: ["skill:a"], env },
  )
  const focus = readFocus("ses-4", env)
  assert.equal(focusIsStale(focus, { closedRequests: [], maxToolCalls: 10 }), false)
  assert.equal(focusIsStale(focus, { closedRequests: ["r1"], maxToolCalls: 10 }), true)
  assert.equal(focusIsStale(undefined, { closedRequests: [], maxToolCalls: 10 }), true)
})

test("a focus that survives too many tool calls is stale", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  runFocusWork({ abilities: ["skill:a"] }, { session: "ses-5", validAbilities: ["skill:a"], env })
  const focus = readFocus("ses-5", env)
  assert.equal(focusIsStale(focus, { closedRequests: [], maxToolCalls: 0 }), true)
  assert.equal(focusIsStale(focus, { closedRequests: [], maxToolCalls: 1 }), false)
})

test("the catalog holds the abilities that exist", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  assert.equal(readAbilityCatalog(env), undefined)
  assert.equal(readFocusProfiles(env), undefined)
  assert.equal(readAbilityCatalogWithProfiles(env), undefined)
  writeAbilityCatalog(["domain:general-development", "skill:implement-features"], env)
  assert.deepEqual(readAbilityCatalog(env), ["domain:general-development", "skill:implement-features"])
  assert.deepEqual(readFocusProfiles(env), {})
  assert.deepEqual(readAbilityCatalogWithProfiles(env), {
    abilities: ["domain:general-development", "skill:implement-features"],
    focusProfiles: {},
  })
})

test("the catalog stores and reads focusProfiles alongside abilities", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  const profiles = {
    "audit-srq": ["skill:req-house-style", "skill:req-authoring-and-audit"],
    explore: ["skill:explore-and-archive"],
  }
  writeAbilityCatalog(
    ["skill:req-house-style", "skill:req-authoring-and-audit", "skill:explore-and-archive"],
    env,
    profiles,
  )
  assert.deepEqual(readAbilityCatalog(env), [
    "skill:req-house-style",
    "skill:req-authoring-and-audit",
    "skill:explore-and-archive",
  ])
  assert.deepEqual(readFocusProfiles(env), profiles)
  assert.deepEqual(readAbilityCatalogWithProfiles(env), {
    abilities: ["skill:req-house-style", "skill:req-authoring-and-audit", "skill:explore-and-archive"],
    focusProfiles: profiles,
  })
})

test("the tool reads the catalog of the machine", () => {
  const { env } = rizzstructionsEnv()
  writeAbilityCatalog(["domain:general-development"], env)
  const outcome = runFocusWork({ abilities: ["domain:general-development"] }, { session: "ses-6", env })
  assert.equal(outcome.ok, true)
  assert.deepEqual(readFocus("ses-6", env)?.abilities, ["domain:general-development"])
})

test("the tool refuses a name that the catalog does not hold", () => {
  const { env } = rizzstructionsEnv()
  writeAbilityCatalog(["domain:general-development"], env)
  const outcome = runFocusWork({ abilities: ["domain:made-up"] }, { session: "ses-7", env })
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /domain:made-up/)
  assert.equal(readFocus("ses-7", env), undefined)
})

test("the tool refuses every name when the machine has no catalog", () => {
  const { env } = withoutRizzstructionsEnv()
  const outcome = runFocusWork({ abilities: ["domain:general-development"] }, { session: "ses-8", env })
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /catalog/)
  assert.equal(readFocus("ses-8", env), undefined)
})

test("the tool resolves a named profile and combines additional abilities without duplicates", () => {
  const { env } = rizzstructionsEnv()
  writeAbilityCatalog(
    ["domain:general-development", "domain:testing-and-reliability", "skill:implement-features"],
    env,
    { "batch-implement": ["domain:general-development", "skill:implement-features"] },
  )
  const outcome = runFocusWork(
    {
      profile: "batch-implement",
      abilities: ["domain:testing-and-reliability", "skill:implement-features"],
      requests: ["req-1"],
    },
    { session: "ses-9", env },
  )
  assert.equal(outcome.ok, true)
  assert.deepEqual(readFocus("ses-9", env)?.abilities, [
    "domain:general-development",
    "skill:implement-features",
    "domain:testing-and-reliability",
  ])
  assert.deepEqual(readFocus("ses-9", env)?.requests, ["req-1"])
})

test("an ability passed as profile is refused with the call that works, an unknown name without one", () => {
  const options = { validAbilities: ["target:shop", "domain:testing", "skill:testing"], focusProfiles: {} }
  const refusalOf = (profile: string): string => {
    const outcome = resolveFocusInput({ profile }, options)
    assert.equal(outcome.ok, false)
    return outcome.ok ? "" : outcome.text
  }
  assert.match(refusalOf("shop"), /pass abilities: \["target:shop"\]/)
  assert.match(refusalOf("testing"), /pass abilities: \["domain:testing","skill:testing"\]/)
  assert.doesNotMatch(refusalOf("nothing"), /pass abilities/)
})

test("the tool refuses an unknown profile and lists valid focus profiles", () => {
  const { env } = rizzstructionsEnv()
  writeAbilityCatalog(["skill:explore-and-archive"], env, { explore: ["skill:explore-and-archive"] })
  const outcome = runFocusWork({ profile: "made-up" }, { session: "ses-10", env })
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /made-up/)
  assert.match(outcome.text, /explore/)
  assert.equal(readFocus("ses-10", env), undefined)
})

test("the tool accepts explicit none as an empty ability list and refuses combining none with profile or abilities", () => {
  const { env } = rizzstructionsEnv()
  writeAbilityCatalog(["domain:general-development"], env, { dev: ["domain:general-development"] })

  const combined = runFocusWork({ none: true, profile: "dev" }, { session: "ses-11", env })
  assert.equal(combined.ok, false)
  assert.match(combined.text, /none: true/)
  assert.equal(readFocus("ses-11", env), undefined)

  const ok = runFocusWork({ none: true, requests: ["req-trivial"] }, { session: "ses-11", env })
  assert.equal(ok.ok, true)
  assert.match(ok.text, /none/)
  const focus = readFocus("ses-11", env)
  assert.deepEqual(focus?.abilities, [])
  assert.deepEqual(focus?.requests, ["req-trivial"])
})

test("focusWorkDescription and formatFocusMenu surface available profiles and craft domains", () => {
  const { env } = rizzstructionsEnv()
  assert.doesNotMatch(focusWorkDescription(env), /Focus profiles:/)
  writeAbilityCatalog(
    ["domain:technical-writing", "domain:general-development", "skill:docusaurus"],
    env,
    { "audit-srq": ["domain:technical-writing"], explore: ["skill:docusaurus"] },
  )
  const desc = focusWorkDescription(env)
  assert.match(desc, /Pass a named `profile`/)
  assert.match(desc, /Focus profiles: audit-srq, explore\./)
  assert.match(desc, /Craft domains: domain:general-development, domain:technical-writing\./)
  assert.match(desc, /none: true/)
  writeAbilityCatalog(["domain:technical-writing", "target:docusaurus"], env, {})
  const noProfileDesc = focusWorkDescription(env)
  assert.doesNotMatch(noProfileDesc, /Pass a named `profile`/)
  assert.match(noProfileDesc, /Project handbooks: target:docusaurus\./)
  assert.match(
    formatFocusMenu({ abilities: ["skill:docusaurus"], focusProfiles: {} }),
    /Abilities: skill:docusaurus\./,
  )
})

test("SRQ-AIA-013: the description of focus_work names every project handbook of the catalog and no usage manual", () => {
  // The catalog of this test is the one of rizzstructions: the registry of the machine that runs
  // the test must not decide which catalog the description reads.
  const { env } = rizzstructionsEnv()
  const available = (abilities: readonly string[]): string => {
    writeAbilityCatalog(abilities, env)
    return focusWorkDescription(env).split(" Available — ")[1]
  }
  const none = "(Or pass none: true for trivial edits.)"
  assert.equal(
    available(["domain:technical-writing", "target:shop", "use:mail", "target:board"]),
    `Project handbooks: target:board, target:shop. Craft domains: domain:technical-writing. ${none}`,
  )
  assert.equal(available(["target:shop"]), `Project handbooks: target:shop. ${none}`)
  assert.equal(available(["target:shop", "skill:release"]), `Project handbooks: target:shop. Abilities: skill:release. ${none}`)
  assert.equal(available(["domain:technical-writing", "use:mail"]), `Craft domains: domain:technical-writing. ${none}`)
})

test("SRQ-AIA-013: focus_work falls back to native IDE skills when rizzstructions is unregistered or disabled", () => {
  const dir = mkdtempSync(join(tmpdir(), "work-focus-native-"))
  try {
    const home = join(dir, "home")
    const state = join(dir, "state")
    const registryPath = join(dir, "cmoniq-tools.json")
    // Install two native Claude Code skills + one non-skill directory (no SKILL.md).
    mkdirSync(join(home, ".claude", "skills", "custom-review"), { recursive: true })
    writeFileSync(join(home, ".claude", "skills", "custom-review", "SKILL.md"), "# custom-review\n")
    mkdirSync(join(home, ".claude", "skills", "deploy-check"), { recursive: true })
    writeFileSync(join(home, ".claude", "skills", "deploy-check", "SKILL.md"), "# deploy-check\n")
    mkdirSync(join(home, ".claude", "skills", "not-a-skill"), { recursive: true })

    // 1. rizzstructions unregistered (only rattorney in registry)
    writeFileSync(
      registryPath,
      JSON.stringify({ version: 1, tools: { rattorney: { package: "@cmoniq/cmoniq-rattorney" } } }),
    )
    const env = {
      HOME: home,
      CMONIQ_WORK_FOCUS_STATE_DIR: state,
      CMONIQ_TOOLS_FILE: registryPath,
      CLAUDE_CODE_SESSION_ID: "ses-cc",
    } as NodeJS.ProcessEnv

    // Even if a stale rizzstructions abilities.json exists on disk, native IDE skills win when rizzstructions is inactive.
    writeAbilityCatalog(["domain:stale-rizz"], env)

    assert.deepEqual(discoverNativeIdeSkills("claude-code", env), [
      "skill:custom-review",
      "skill:deploy-check",
    ])
    assert.deepEqual(resolveAbilityCatalog({ env }), {
      abilities: ["skill:custom-review", "skill:deploy-check"],
      focusProfiles: {},
    })
    assert.match(focusWorkDescription(env), /Abilities: skill:custom-review, skill:deploy-check\./)

    const ok = runFocusWork({ abilities: ["skill:custom-review"] }, { session: "ses-cc", env })
    assert.equal(ok.ok, true)
    assert.deepEqual(readFocus("ses-cc", env)?.abilities, ["skill:custom-review"])

    const bad = runFocusWork({ abilities: ["domain:stale-rizz"] }, { session: "ses-cc", env })
    assert.equal(bad.ok, false)
    assert.match(bad.text, /skill:custom-review/)

    // 2. rizzstructions registered but disabled -> still falls back to native IDE skills
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        tools: {
          rattorney: { package: "@cmoniq/cmoniq-rattorney" },
          rizzstructions: { package: "@cmoniq/cmoniq-rizzstructions", enabled: false },
        },
      }),
    )
    assert.deepEqual(resolveAbilityCatalog({ env }), {
      abilities: ["skill:custom-review", "skill:deploy-check"],
      focusProfiles: {},
    })

    // 3. rizzstructions registered and enabled -> switches back to rizzstructions catalog
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        tools: {
          rattorney: { package: "@cmoniq/cmoniq-rattorney" },
          rizzstructions: { package: "@cmoniq/cmoniq-rizzstructions", enabled: true },
        },
      }),
    )
    assert.deepEqual(resolveAbilityCatalog({ env }), {
      abilities: ["domain:stale-rizz"],
      focusProfiles: {},
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("SRQ-AIA-013: an explicit none is recorded even when the machine holds no ability catalog", () => {
  const { env, dir } = withoutRizzstructionsEnv()
  try {
    // No catalog on disk and no registry: the machine holds no ability to name.
    const outcome = runFocusWork({ none: true, requests: ["req-trivial"] }, { session: "ses-none", env })
    assert.equal(outcome.ok, true, outcome.text)
    assert.match(outcome.text, /none/)
    const focus = readFocus("ses-none", env)
    assert.deepEqual(focus?.abilities, [])
    assert.deepEqual(focus?.requests, ["req-trivial"])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("SRQ-AIA-013: a missing cmoniq-tools.json falls back to the native skills of the session IDE", () => {
  const { env, dir } = withoutRizzstructionsEnv()
  try {
    const home = join(dir, "home")
    // The skills of the session IDE (Claude Code) and the skills of another IDE (Codex).
    mkdirSync(join(home, ".claude", "skills", "custom-review"), { recursive: true })
    writeFileSync(join(home, ".claude", "skills", "custom-review", "SKILL.md"), "# custom-review\n")
    mkdirSync(join(home, ".agents", "skills", "codex-only"), { recursive: true })
    writeFileSync(join(home, ".agents", "skills", "codex-only", "SKILL.md"), "# codex-only\n")
    const sessionEnv = { ...env, HOME: home, CLAUDE_CODE_SESSION_ID: "ses-cc" } as NodeJS.ProcessEnv

    // The catalog of rizzstructions is the leftover of a tool that is not there: it is not read.
    writeAbilityCatalog(["domain:stale-rizz"], sessionEnv)

    assert.deepEqual(resolveAbilityCatalog({ env: sessionEnv }), {
      abilities: ["skill:custom-review"],
      focusProfiles: {},
    })
    assert.equal(
      resolveAbilityCatalog({ env: sessionEnv })?.abilities.includes("domain:stale-rizz"),
      false,
      "the catalog of rizzstructions is read while rizzstructions is not registered",
    )
    assert.match(focusWorkDescription(sessionEnv), /Abilities: skill:custom-review\./)

    const ok = runFocusWork({ abilities: ["skill:custom-review"] }, { session: "ses-cc", env: sessionEnv })
    assert.equal(ok.ok, true, ok.text)
    assert.deepEqual(readFocus("ses-cc", sessionEnv)?.abilities, ["skill:custom-review"])

    const stale = runFocusWork({ abilities: ["domain:stale-rizz"] }, { session: "ses-cc", env: sessionEnv })
    assert.equal(stale.ok, false)
    assert.match(stale.text, /skill:custom-review/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("SRQ-AIA-013: the refusal of an unknown ability names the way out when the catalog holds no ability", () => {
  const { env, dir } = withoutRizzstructionsEnv()
  try {
    const home = join(dir, "home")
    // The session IDE holds no native skill: the catalog of the session is empty.
    const sessionEnv = { ...env, HOME: home, CLAUDE_CODE_SESSION_ID: "ses-cc" } as NodeJS.ProcessEnv
    assert.deepEqual(resolveAbilityCatalog({ env: sessionEnv }), { abilities: [], focusProfiles: {} })

    const outcome = runFocusWork({ abilities: ["skill:made-up"] }, { session: "ses-empty", env: sessionEnv })
    assert.equal(outcome.ok, false)
    assert.match(outcome.text, /skill:made-up/)
    assert.match(outcome.text, /none: true/)
    assert.doesNotMatch(
      outcome.text,
      /The abilities that exist:/,
      "the refusal names a list of the abilities that exist, and the list is empty",
    )
    assert.doesNotMatch(outcome.text, /exist:\s*\./, "the refusal holds a trailing empty list")
    assert.equal(readFocus("ses-empty", sessionEnv), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("SRQ-AIA-013: the fallback names the skills of the session IDE and not those of the other IDEs", () => {
  const { env, dir } = withoutRizzstructionsEnv()
  try {
    const home = join(dir, "home")
    const registryPath = join(dir, "cmoniq-tools.json")
    // The registry names the IDEs of the machine: the session of this test runs in Claude Code.
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        tools: { rattorney: { package: "@cmoniq/cmoniq-rattorney" } },
        ides: { "claude-code": { enabled: true }, codex: { enabled: true } },
      }),
    )
    mkdirSync(join(home, ".claude", "skills", "cc-only"), { recursive: true })
    writeFileSync(join(home, ".claude", "skills", "cc-only", "SKILL.md"), "# cc-only\n")
    mkdirSync(join(home, ".agents", "skills", "codex-only"), { recursive: true })
    writeFileSync(join(home, ".agents", "skills", "codex-only", "SKILL.md"), "# codex-only\n")
    const sessionEnv = {
      ...env,
      HOME: home,
      CMONIQ_TOOLS_FILE: registryPath,
      CLAUDE_CODE_SESSION_ID: "ses-cc",
    } as NodeJS.ProcessEnv

    assert.deepEqual(resolveAbilityCatalog({ env: sessionEnv }), {
      abilities: ["skill:cc-only"],
      focusProfiles: {},
    })
    // The IDE of the session decides, also when the caller names it.
    assert.deepEqual(resolveAbilityCatalog({ env: sessionEnv, ide: "codex" }), {
      abilities: ["skill:codex-only"],
      focusProfiles: {},
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("SRQ-AIA-014: focusWorkOwner selects rattorney, rizzstructions, or none across all registry states", () => {
  const dir = mkdtempSync(join(tmpdir(), "work-focus-owner-"))
  try {
    const registryPath = join(dir, "cmoniq-tools.json")
    const env = { CMONIQ_TOOLS_FILE: registryPath } as NodeJS.ProcessEnv

    // Missing registry -> none
    assert.equal(focusWorkOwner(env), "none")

    // Both registered & enabled -> rattorney only
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        tools: {
          rattorney: { package: "@cmoniq/cmoniq-rattorney", enabled: true },
          rizzstructions: { package: "@cmoniq/cmoniq-rizzstructions", enabled: true },
        },
      }),
    )
    assert.equal(focusWorkOwner(env), "rattorney")

    // rattorney disabled + rizzstructions enabled -> rizzstructions only
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        tools: {
          rattorney: { package: "@cmoniq/cmoniq-rattorney", enabled: false },
          rizzstructions: { package: "@cmoniq/cmoniq-rizzstructions", enabled: true },
        },
      }),
    )
    assert.equal(focusWorkOwner(env), "rizzstructions")

    // rattorney absent + rizzstructions enabled -> rizzstructions only
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        tools: { rizzstructions: { package: "@cmoniq/cmoniq-rizzstructions" } },
      }),
    )
    assert.equal(focusWorkOwner(env), "rizzstructions")

    // Both disabled -> none
    writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        tools: {
          rattorney: { package: "@cmoniq/cmoniq-rattorney", enabled: false },
          rizzstructions: { package: "@cmoniq/cmoniq-rizzstructions", enabled: false },
        },
      }),
    )
    assert.equal(focusWorkOwner(env), "none")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a call that names only requests keeps the abilities of the focus, and needs one", () => {
  const { env, dir } = rizzstructionsEnv()
  try {
    const call = (args: unknown) => runFocusWork(args, { session: "ses-requests-only", validAbilities: ["skill:a"], env })
    assert.match(call({ requests: ["r1"] }).text, /needs `profile`/)
    assert.equal(readFocus("ses-requests-only", env), undefined)

    assert.ok(call({ abilities: ["skill:a"], requests: ["r1", "r2"] }).ok)
    const moved = call({ requests: ["r2"] })
    assert.ok(moved.ok, moved.text)
    assert.match(moved.text, /skill:a/)
    assert.deepEqual(readFocus("ses-requests-only", env)?.requests, ["r2"])
    assert.deepEqual(readFocus("ses-requests-only", env)?.abilities, ["skill:a"])
    assert.ok(!call({}).ok)

    assert.ok(call({ none: true }).ok)
    assert.match(call({ requests: ["r1"] }).text, /none/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("focus_work preserves active target:* handbooks unless explicitly replaced or cleared via none", () => {
  const { env, dir } = rizzstructionsEnv()
  try {
    writeAbilityCatalog(
      ["target:preact", "target:babel", "domain:testing-and-reliability", "domain:general-development"],
      env,
      { "test-prof": ["domain:testing-and-reliability"] },
    )
    assert.match(
      formatFocusMenu({
        abilities: ["target:preact", "domain:testing-and-reliability"],
        focusProfiles: {},
      }),
      /Project handbooks: target:preact\./,
    )

    // Cold first focus with activeTargets from session preserves target:preact when only a domain is named.
    const first = runFocusWork(
      { abilities: ["domain:testing-and-reliability"] },
      { session: "ses-preserve", env, activeTargets: ["target:preact"] },
    )
    assert.equal(first.ok, true, first.text)
    assert.deepEqual(readFocus("ses-preserve", env)?.abilities, ["target:preact", "domain:testing-and-reliability"])

    // Switching domain via profile without naming a target preserves target:preact from recorded focus.
    const second = runFocusWork({ abilities: ["domain:general-development"] }, { session: "ses-preserve", env })
    assert.equal(second.ok, true, second.text)
    assert.deepEqual(readFocus("ses-preserve", env)?.abilities, ["target:preact", "domain:general-development"])

    // Naming a replacement target:* switches cleanly without keeping the old target:*.
    const switched = runFocusWork(
      { abilities: ["target:babel", "domain:general-development"] },
      { session: "ses-preserve", env },
    )
    assert.equal(switched.ok, true, switched.text)
    assert.deepEqual(readFocus("ses-preserve", env)?.abilities, ["target:babel", "domain:general-development"])

    // Explicit none: true still clears to empty ability list.
    const cleared = runFocusWork({ none: true }, { session: "ses-preserve", env })
    assert.equal(cleared.ok, true, cleared.text)
    assert.deepEqual(readFocus("ses-preserve", env)?.abilities, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("clearFocus unlinks the session file and pruneStaleFocusFiles spares abilities.json and recent sessions", () => {
  const dir = stateDir()
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: dir } as NodeJS.ProcessEnv
  try {
    writeAbilityCatalog(["domain:general-development"], env)
    const sampleFocus = { requests: [], abilities: ["domain:general-development"], setAt: Date.now(), toolCalls: 0 }
    writeFocus("ses-old", sampleFocus, env)
    writeFocus("ses-fresh", sampleFocus, env)
    writeFocus("ses-cleared", sampleFocus, env)

    const clearedPath = focusFile("ses-cleared", env)
    assert.equal(existsSync(clearedPath), true)
    clearFocus("ses-cleared", env)
    assert.equal(existsSync(clearedPath), false, "clearFocus removes the session file instead of leaving 0-byte clutter")

    const oldTimeSec = (Date.now() - 10 * 24 * 60 * 60 * 1000) / 1000
    const oldSessionPath = focusFile("ses-old", env)
    const catalogPath = abilityCatalogFile(env)
    utimesSync(oldSessionPath, oldTimeSec, oldTimeSec)
    utimesSync(catalogPath, oldTimeSec, oldTimeSec)

    const removed = pruneStaleFocusFiles(focusStateDir(env), { intervalMs: 0, keepDays: 7 })
    assert.equal(removed, 1)
    assert.equal(existsSync(oldSessionPath), false, "stale session focus file is pruned")
    assert.equal(existsSync(focusFile("ses-fresh", env)), true, "recent session focus file is preserved")
    assert.equal(existsSync(catalogPath), true, "abilities.json catalog is never pruned even when old")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("writeSessionWorktreeLog rotates to .1.log when exceeding maxBytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-worktree-log-"))
  try {
    writeSessionWorktreeLog("first-entry-padding-0123456789", { logDir: dir, maxBytes: 40 })
    assert.equal(existsSync(join(dir, "session-worktree.1.log")), false)
    writeSessionWorktreeLog("second-entry-after-rotation", { logDir: dir, maxBytes: 40 })
    assert.equal(existsSync(join(dir, "session-worktree.1.log")), true, "rotated backup log is created")
    assert.match(readFileSync(join(dir, "session-worktree.1.log"), "utf8"), /first-entry-padding/)
    assert.match(readFileSync(join(dir, "session-worktree.log"), "utf8"), /second-entry-after-rotation/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
