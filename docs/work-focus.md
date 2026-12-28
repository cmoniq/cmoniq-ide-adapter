# The work focus — the agent names the knowledge of its work

Governing requirements: `ide-adapter` (`SRQ-AIA-011`..`SRQ-AIA-014`), `rattorney` (`SRQ-RAT-139`, `SRQ-RAT-175`), and `rizzstructions` (`SRQ-RIZ-003`, `SRQ-RIZ-064`, `SRQ-RIZ-074`).

## Why

rizzstructions chose the knowledge of a session by itself, and it chose badly:

- The model judge (an independent call through quotapus) never ran: a strong path or repository signal
  always decided first. The logs showed 0 model identifications in 2 days.
- The craft domains matched on keywords. `requirements-engineering` never matched in a session full of
  requirement work, and `testing-and-reliability` stayed on in a session that was not about testing.
- The project handbook matched on the repository. In a repository with many projects, "repository =
  simon-workbench" is too coarse.
- The work text kept the oldest 4000 characters of the digest, not the newest.

## The principle

**The agent judges its own work, and is forced to.** The agent knows its work best; an outside judge sees a
weak copy of it. What follows from the judgement is deterministic.

**Facts are matched, meaning is judged.** Which project handbook applies is a fact of the changed paths, so
path matching stays. What kind of work it is, is meaning, so keyword matching, repository matching and the
model judge are removed.

## Vocabulary

| Term | Meaning |
|---|---|
| **rizzdeck** | The source of the instructions of one Cmoniq tool. |
| **rizzplay** | The compiled, read-only bundle of one tool and one surface (`rattorney.cli.json`, `rattorney.tools-cli.json`). One rizzdeck compiles into a set of rizzplays. Kept as implemented. |
| **rizz** | One skill or one reminder within rizzstructions, in all its forms (full, brief, nudge). New term. |
| **ability needed for the work** | `domain:<id>` (a craft domain with all its rizzes), `target:<id>` (the target scope of a project handbook), `use:<id>` (the use scope of a project handbook), `reminder:<id>` (one reminder of rizzstructions), or `skill:<id>` (one skill, of rizzstructions or a native skill of the IDE of the session). |
| **focus** | The requests the agent works on now, and the abilities needed for the work that it named for them. A focus without requests holds for the whole session. |

**Naming the domain is the default.** Single rizzes are named only when the agent sees that only a subset of a
domain is relevant. The judgement has to be efficient.

## The tool `focus_work` (and optional `read_request.focus`)

One tool does everything: it starts a request, switches to the next one, and judges again. Each call is a
**complete judgement**: a judgement call is cheap, and judging again is the same act.

- **Arguments:** a named `profile` from the ability catalog, explicit `abilities` (`<kind>:<id>`), both
  combined, or explicit `none: true` for trivial edits needing no optional craft domain or skill, plus
  optional `requests` (open request ids).
- **Preserving active project handbooks (`target:*`):** when a `focus_work` or `read_request.focus` call
  names only craft domains, focus profiles, or skills without naming a replacement `target:*`,
  `ide-adapter` automatically preserves valid active `target:*` project handbooks from the recorded focus
  (or from the session's active handbooks via `activeTargets` / harness status). Naming a replacement
  `target:*` switches cleanly without keeping the earlier target, and explicit `none: true` clears the
  ability list to empty.
- **Zero extra round-trip on `read_request`:** when `rattorney` is active and an ability catalog exists,
  `read_request` also accepts the same optional `focus` object (`{ profile?, abilities?, none? }`),
  validating atomically before saving and binding the resolved focus to the raised request ids.
- **Auto-binding:** when `focus_work` omits `requests` while the session holds open requests, `rattorney`
  binds the focus to the currently open request ids automatically.
- **The current request:** `focus_work` with `requests` alone names the request the agent works on now and
  keeps the abilities of the focus. `rattorney` refuses an id that is no open request of the session, reads `:`
  and `.` in the time part of an id as `-` (logged as `rattorney.request_id.repaired`), asks
  for the current request while several are open, none is named, and the session already holds an active
  focus covering an open request (or a task-focus lock) — staying silent while unfocused so it does not
  prompt an invalid `requests`-only call — and moves the focus to the rest of the message once the named
  requests are validated (`SRQ-RAT-192`). The list of active requests marks it.
- **Validation, visible menu & native IDE skill fallback (`SRQ-AIA-013`):** an unknown profile or
  ability is refused with the valid list, and `focusWorkDescription(env, ide)` / `formatFocusMenu(catalog)`
  dynamically list available project handbooks (`target:*`), focus profiles, craft domains, or fallback
  abilities (omitting `Pass a named profile` guidance from `focusWorkDescription`, `profile: "<profile>"`
  from call hints, and the `profile` property from `focus_work` and `read_request.focus` MCP input schemas
  when the ability catalog defines no focus profiles). A project is a
  valid name only where it has something to deliver: `target:<id>` needs a project handbook,
  `use:<id>` a usage manual. An explicit `none: true` is answered before the catalog is read, so
  a session that needs no optional craft domain or skill records an empty focus even when the machine
  holds no ability catalog. Through `resolveAbilityCatalog`,
  `rizzstructions`'s published `abilities.json` is used while `rizzstructions` is registered and
  enabled in `cmoniq-tools.json`; while `rizzstructions` is unregistered or disabled, `ide-adapter`
  falls back to the native skills (`skill:<id>` via `discoverNativeIdeSkills`) of the agentic IDE
  of the session - and to nothing else: the published catalog is then the leftover of a tool that
  is not there, and the skills of the other IDEs of the machine are not the skills of this
  session.

### Request by request

Exactly one focus is current. The agent works request by request, and only the knowledge of the current focus
is delivered. Simon: *"we need to tell the agent to work request-by-request and inject only the relevant skills
for the currently worked on request!!! this can be a sophisticated process, because that is where the value of
my system is!!!"*

### When the focus must be renewed

The focus is **missing** when no focus is recorded, or when an active open request exists while no active
`taskFocus` lower-bound lock holds and the recorded focus names no open request of the session. It is
**stale** when, since the focus was last set:

- a reading opened new requests not covered by the recorded focus;
- every request named by the recorded focus was closed (`validate_request`); or
- a task without a `taskFocus` was claimed (claiming a task carrying a `taskFocus` installs a fresh locked
  focus instead per `SRQ-RAT-182`).

Compactions, reads, searches, and long refactors on the same focused request do **not** expire the focus.

### Enforcement

- **With rattorney (`SRQ-RAT-175`):** writes are gated at **write time** on real work boundaries only.
  Reads, requirement lookups, chat-only turns, and scratch `/tmp`-only shell writes outside the
  repository and working directory (non-opaque, non-process-signalling, including read-only `oxlint`,
  `biome`, and `eslint` checks) stay ungated. When a reading opens requests without a focus (and no
  `taskFocus` lock holds), the reading answer includes an actionable reminder stating that writes are
  refused until focus is set, a concrete `focus_work(...)` call snippet (omitting `profile` when the
  catalog defines no focus profiles), and the compact catalog menu (project handbooks, focus profiles,
  and craft domains). Any detected workspace, working-directory, or opaque write while focus is missing
  or stale is refused with the instruction to call `focus_work` plus the same menu, and logged as
  `rattorney.focus.refused`. A refused `focus_work` call and a reading refused for its `focus` are logged
  under the same event.
- **Without rattorney (`SRQ-RIZ-074`):** rizzstructions refuses a write while the session has no focus.
- **One answer to "does this command write?":** both gates ask `shellCommandWrites` of ide-adapter, which reads
  a command the way a shell does. A program whose effect nobody can see (`python3 build.py`) counts as a write,
  and so does the command in the text of `env -S` (`env -S "rm x"`) and the program in a setting of `git -c`
  (`git -c core.fsmonitor=myhook status`). The two gates answer the same for the same command, apart from the
  commands each of them exempts.

## Delivery and release

- rizzstructions delivers only the scopes and rizzes the focus names, plus the project handbooks the
  place of work selects and the usage manuals the tool calls select (SRQ-RIZ-003). The place of work is
  the last changed path that selects a project handbook, so the project stays when the focus changes.
  A tool call selects a usage manual when it runs a command of the project, calls its MCP server, names its
  host or changes a path of the manual
  ([reference](../../rizzstructions/docs/reference.md#what-selects-a-usage-manual)). The manual stays until the
  session ends, because no call says that a project is no longer used.
- **Release** when the focus changes, and nothing selects a scope or a rizz any more (SRQ-RIZ-049,
  SRQ-SRT-016):
  1. rizzstructions stops delivering it;
  2. rizzstructions writes a **terraform** into the session that names its origin (e.g. `skill:use-rattorney`);
  3. squirrelevant treats every earlier section of a rizzstructions kind with that origin as no longer relevant
     and cuts it, immediately or cache-aware. A section of the same origin delivered after the terraform stays.

  **Terraform vs landmark** (Simon, 2026-12-14): *"landmark mark the context, they don't give instructions"*.
  A landmark only marks the context; a terraform instructs a change of it. This follows the existing division of
  labour: the tool states a fact in the context, and squirrelevant owns the rule (just as a `rattorney.decision`
  landmark finishes the area of its request under squirrelevant's area rule).

  No IDE can take text out of its transcript (all four adapters refuse `withdraw`), so this is how unloading
  works.
- **No compaction step for now.** The summarizing call passes through squirrelevant too, so cut sections are
  not summarized. Telling the compaction to leave them out would only matter while squirrelevant holds cuts
  back for the cache, or when squirrelevant isn't in the path. It's added only if tracehound shows summaries
  carrying withdrawn rizzes.
- **No "no longer applies" message** to the agent; Simon judged it unneeded.
- **Switching back** to an earlier request delivers its knowledge again. That context bloat is accepted in
  favour of skill adherence, and its cost is analysed later.

## Who learns of the focus

| Setup | How the focus reaches rizzstructions |
|---|---|
| rattorney + rizzstructions | the contract snapshot that rattorney sends on every change of the contract state, which now carries the focus |
| rizzstructions only | rizzstructions serves `focus_work` itself |
| rattorney only | nobody needs to learn of it: the answer of `focus_work` names the native skills to load |

## Where it lives

The module `@cmoniq/cmoniq-ide-adapter` (`src/work-focus/`) holds:
- the ability catalog resolver (`resolveAbilityCatalog`) and native IDE skill discovery (`discoverNativeIdeSkills`);
- the validation (`resolveFocusInput`, `unknownAbilities`);
- the tool (`FOCUS_WORK_TOOL_NAME`, `FOCUS_WORK_ARGUMENT_SCHEMA`, `focusWorkDescription`, `runFocusWork`);
- the focus store (`readFocus`, `writeFocus`), in the state directory, because hooks of some IDEs run as short-lived processes;
- the single-offer serving rule (`focusWorkOwner`, `SRQ-AIA-014`);
- the tool-call counter.

Exactly one host serves `focus_work` when `cmoniq-tools.json` is present (`focusWorkOwner(env)`):
- `"rattorney"` while `rattorney` is registered and enabled;
- `"rizzstructions"` while `rattorney` is unregistered or disabled and `rizzstructions` is registered and enabled (standalone `rizzstructions` without a `cmoniq-tools.json` also advertises `focus_work`);
- `"none"` when neither tool is registered and enabled.

The module does **not** hold the gates (rattorney), the delivery and release (rizzstructions), or the
contract snapshot (rattorney).

## Still to check

- That the traffic of all four IDEs passes through squirrelevant.
- The quality of the agents' judgements is measured from live sessions with tracehound, after the concept
  has been in use for a while. There is no eval set up front. The first known case: session `af07d819`
  needed `requirements-engineering` and never got it.
