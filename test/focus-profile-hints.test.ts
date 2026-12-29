import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { readFocus, resolveFocusInput, runFocusWork } from "../src/work-focus/index.js"

test("passing a full <kind>:<id> ability as profile suggests passing abilities with that exact ability", () => {
  const options = {
    validAbilities: ["target:shikijs", "domain:shikijs", "domain:testing-and-reliability"],
    focusProfiles: {},
  }

  const targetRefusal = resolveFocusInput({ profile: "target:shikijs" }, options)
  assert.equal(targetRefusal.ok, false)
  if (!targetRefusal.ok) {
    assert.equal(
      targetRefusal.text,
      'Unknown focus profile "target:shikijs". Valid focus profiles: (none). "target:shikijs" is an ability: pass abilities: ["target:shikijs"].',
    )
  }

  const domainRefusal = resolveFocusInput({ profile: "domain:testing-and-reliability" }, options)
  assert.equal(domainRefusal.ok, false)
  if (!domainRefusal.ok) {
    assert.match(domainRefusal.text, /"domain:testing-and-reliability" is an ability: pass abilities: \["domain:testing-and-reliability"\]\./)
  }
})

test("passing a full ability as profile still gives the ability hint even when focus profiles exist", () => {
  const outcome = resolveFocusInput(
    { profile: "target:shikijs" },
    {
      validAbilities: ["target:shikijs", "domain:general-development"],
      focusProfiles: { dev: ["domain:general-development"] },
    },
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.match(outcome.text, /Valid focus profiles: dev\./)
    assert.match(outcome.text, /"target:shikijs" is an ability: pass abilities: \["target:shikijs"\]\./)
  }
})

test("unknown profile when no focus profiles exist surfaces available abilities without breaking non-ability refusals", () => {
  const dir = mkdtempSync(join(tmpdir(), "focus-profile-hints-"))
  try {
    const env = { CMONIQ_WORK_FOCUS_STATE_DIR: dir } as NodeJS.ProcessEnv
    const outcome = runFocusWork(
      { profile: "nonexistent" },
      {
        session: "ses-hints",
        validAbilities: ["target:shikijs", "domain:testing-and-reliability"],
        focusProfiles: {},
        env,
      },
    )
    assert.equal(outcome.ok, false)
    assert.equal(
      outcome.text,
      'Unknown focus profile "nonexistent". Valid focus profiles: (none). Available abilities: target:shikijs, domain:testing-and-reliability (or none: true).',
    )
    assert.doesNotMatch(outcome.text, /pass abilities/)
    assert.equal(readFocus("ses-hints", env), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("unknown profile when focus profiles exist lists only valid focus profiles", () => {
  const outcome = resolveFocusInput(
    { profile: "nonexistent" },
    {
      validAbilities: ["target:shikijs", "domain:general-development"],
      focusProfiles: { dev: ["domain:general-development"] },
    },
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.text, 'Unknown focus profile "nonexistent". Valid focus profiles: dev.')
  }
})

test("unknown profile when both focus profiles and abilities are empty suggests none: true", () => {
  const outcome = resolveFocusInput(
    { profile: "nonexistent" },
    { validAbilities: [], focusProfiles: {} },
  )
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(
      outcome.text,
      'Unknown focus profile "nonexistent". Valid focus profiles: (none). Pass `none: true` for work that needs no optional craft domain or skill.',
    )
  }
})
