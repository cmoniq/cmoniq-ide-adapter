import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  focusIsStale,
  focusWorkDescription,
  formatFocusMenu,
  parseAbility,
  readAbilityCatalog,
  readAbilityCatalogWithProfiles,
  readFocus,
  readFocusProfiles,
  runFocusWork,
  unknownAbilities,
  writeAbilityCatalog,
} from "../src/work-focus/index.js"

/** The state directory of a test that must not touch the state of the machine. */
function stateDir(): string {
  return mkdtempSync(join(tmpdir(), "work-focus-"))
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
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  writeAbilityCatalog(["domain:general-development"], env)
  const outcome = runFocusWork({ abilities: ["domain:general-development"] }, { session: "ses-6", env })
  assert.equal(outcome.ok, true)
  assert.deepEqual(readFocus("ses-6", env)?.abilities, ["domain:general-development"])
})

test("the tool refuses a name that the catalog does not hold", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  writeAbilityCatalog(["domain:general-development"], env)
  const outcome = runFocusWork({ abilities: ["domain:made-up"] }, { session: "ses-7", env })
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /domain:made-up/)
  assert.equal(readFocus("ses-7", env), undefined)
})

test("the tool refuses every name when the machine has no catalog", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  const outcome = runFocusWork({ abilities: ["domain:general-development"] }, { session: "ses-8", env })
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /catalog/)
  assert.equal(readFocus("ses-8", env), undefined)
})

test("the tool resolves a named profile and combines additional abilities without duplicates", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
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

test("the tool refuses an unknown profile and lists valid focus profiles", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  writeAbilityCatalog(["skill:explore-and-archive"], env, { explore: ["skill:explore-and-archive"] })
  const outcome = runFocusWork({ profile: "made-up" }, { session: "ses-10", env })
  assert.equal(outcome.ok, false)
  assert.match(outcome.text, /made-up/)
  assert.match(outcome.text, /explore/)
  assert.equal(readFocus("ses-10", env), undefined)
})

test("the tool accepts explicit none as an empty ability list and refuses combining none with profile or abilities", () => {
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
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
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: stateDir() } as NodeJS.ProcessEnv
  assert.doesNotMatch(focusWorkDescription(env), /Focus profiles:/)
  writeAbilityCatalog(
    ["domain:technical-writing", "domain:general-development", "skill:docusaurus"],
    env,
    { "audit-srq": ["domain:technical-writing"], explore: ["skill:docusaurus"] },
  )
  const desc = focusWorkDescription(env)
  assert.match(desc, /Focus profiles: audit-srq, explore\./)
  assert.match(desc, /Craft domains: domain:general-development, domain:technical-writing\./)
  assert.match(desc, /none: true/)
  assert.match(
    formatFocusMenu({ abilities: ["skill:docusaurus"], focusProfiles: {} }),
    /Abilities: skill:docusaurus\./,
  )
})
